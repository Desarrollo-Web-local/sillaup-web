"use server";

import { isAuthRetryableFetchError, type AuthError } from "@supabase/supabase-js";
import { updateTag } from "next/cache";
import { redirect } from "next/navigation";
import { CMS_TAG, parseUrlList, realPhotosKey } from "@/lib/cms";
import { contentDefaults, imageContentKeys, isContentKey } from "@/lib/content";
import { products } from "@/lib/products";
import { createServerSupabase, requireAdmin } from "@/lib/supabase-server";

export type ActionResult = { ok: true; message: string } | { ok: false; error: string };

/**
 * Turns a Supabase Auth sign-in error into a message that says what actually failed, instead of
 * reporting every failure as wrong credentials. The full error is logged on the server.
 */
function signInErrorMessage(error: AuthError): string {
  if (isAuthRetryableFetchError(error) || error.status === 0 || (error.status ?? 0) >= 500) {
    return "No se pudo conectar con el servidor de autenticación. Revisa que el proyecto de Supabase esté activo (no pausado) e inténtalo de nuevo";
  }
  switch (error.code) {
    case "invalid_credentials":
      return "Correo o contraseña incorrectos";
    case "email_not_confirmed":
      return "El correo de esta cuenta aún no está confirmado. Confírmalo en Supabase (Authentication > Users)";
    case "over_request_rate_limit":
      return "Demasiados intentos de inicio de sesión. Espera unos minutos e inténtalo de nuevo";
    case "user_banned":
      return "Esta cuenta está bloqueada en Supabase";
    case "email_provider_disabled":
      return "El inicio de sesión con correo está desactivado en Supabase (Authentication > Providers)";
  }
  if (error.status === 429) return "Demasiados intentos de inicio de sesión. Espera unos minutos e inténtalo de nuevo";
  if (error.status === 401 || error.status === 403) {
    return "La clave de Supabase del sitio no es válida. Revisa NEXT_PUBLIC_SUPABASE_ANON_KEY";
  }
  return `No se pudo iniciar sesión (${error.code ?? error.status ?? "error desconocido"})`;
}

export async function signIn(_: ActionResult | null, data: FormData): Promise<ActionResult> {
  const email = String(data.get("email") ?? "").trim().toLowerCase();
  const password = String(data.get("password") ?? "");
  if (!email || !password) return { ok: false, error: "Ingresa tu correo y contraseña" };

  let supabase: Awaited<ReturnType<typeof createServerSupabase>>;
  try {
    supabase = await createServerSupabase();
  } catch (err) {
    console.error("[admin] signIn: Supabase no configurado", err);
    return { ok: false, error: "El panel no está configurado: faltan NEXT_PUBLIC_SUPABASE_URL o NEXT_PUBLIC_SUPABASE_ANON_KEY" };
  }

  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    console.error("[admin] signIn: error de Supabase Auth", { code: error.code, status: error.status, message: error.message });
    return { ok: false, error: signInErrorMessage(error) };
  }

  const { data: isAdmin, error: rpcError } = await supabase.rpc("is_admin");
  if (rpcError) {
    console.error("[admin] signIn: error al verificar is_admin()", rpcError);
    await supabase.auth.signOut();
    return {
      ok: false,
      error: `No se pudo verificar el acceso de administrador (${rpcError.code ?? "error"}). Revisa que supabase/cms.sql esté aplicado en el proyecto`,
    };
  }
  if (isAdmin !== true) {
    await supabase.auth.signOut();
    return { ok: false, error: "Esta cuenta no tiene acceso al panel: su correo no está en la tabla admin_users" };
  }
  redirect("/admin");
}

export async function signOut() {
  const supabase = await createServerSupabase();
  await supabase.auth.signOut();
  redirect("/admin/login");
}

/**
 * Saves the edited site texts. A field equal to its default (or left empty) removes the
 * override, so the database only holds real changes.
 */
export async function saveTexts(data: FormData): Promise<ActionResult> {
  const { supabase } = await requireAdmin();

  const upserts: { key: string; value: string; updated_at: string }[] = [];
  const resets: string[] = [];
  const now = new Date().toISOString();
  for (const [key, raw] of data.entries()) {
    if (!isContentKey(key) || typeof raw !== "string") continue;
    const value = raw.trim().slice(0, 5000);
    if (key === "testimonials.videos") {
      const invalid = parseUrlList(value).find((url) => url.length > 1000 || !isHttpUrl(url));
      if (invalid) return { ok: false, error: `Dirección de video inválida: ${invalid}` };
    }
    if (imageContentKeys.has(key) && value && (value.length > 1000 || !isImageUrl(value))) {
      return { ok: false, error: `Dirección de imagen inválida: ${value}. Debe comenzar con https:// o /` };
    }
    if (!value || value === contentDefaults[key]) resets.push(key);
    else upserts.push({ key, value, updated_at: now });
  }

  if (upserts.length) {
    const { error } = await supabase.from("site_content").upsert(upserts);
    if (error) return { ok: false, error: `No se pudieron guardar los textos: ${error.message}` };
  }
  if (resets.length) {
    const { error } = await supabase.from("site_content").delete().in("key", resets);
    if (error) return { ok: false, error: `No se pudieron restablecer los textos: ${error.message}` };
  }
  updateTag(CMS_TAG);
  return { ok: true, message: "Textos guardados y publicados" };
}

const text = (data: FormData, key: string, max: number) => {
  const value = String(data.get(key) ?? "").trim().slice(0, max);
  return value || null;
};

const isHttpUrl = (value: string) => /^https?:\/\/\S+$/i.test(value);
/** An uploaded or external image (https://...) or a file served by the site itself (/images/...). */
const isImageUrl = (value: string) => isHttpUrl(value) || /^\/(?!\/)\S+$/.test(value);

export async function saveProduct(data: FormData): Promise<ActionResult> {
  const { supabase } = await requireAdmin();

  const slug = String(data.get("slug") ?? "");
  const base = products.find((p) => p.slug === slug);
  if (!base) return { ok: false, error: "Producto desconocido" };
  // Only store what differs from products.ts, like saveTexts does
  const changed = <T,>(value: T, original: T) => (value === original ? null : value);

  const priceRaw = String(data.get("price") ?? "").replace(/[^\d]/g, "");
  const price = Number(priceRaw);
  if (!priceRaw || !Number.isSafeInteger(price) || price <= 0) return { ok: false, error: "Ingresa el precio: un número mayor a 0, por ejemplo 390000" };

  const discountRaw = String(data.get("discount_percent") ?? "").trim();
  const discount = discountRaw ? Number(discountRaw) : 0;
  if (!Number.isInteger(discount) || discount < 0 || discount > 90) return { ok: false, error: "El descuento debe ser un número entero entre 0 y 90" };

  const offerEndsAt = text(data, "offer_ends_at", 10);
  if (offerEndsAt && !/^\d{4}-\d{2}-\d{2}$/.test(offerEndsAt)) return { ok: false, error: "Fecha de término de la oferta inválida" };

  // Empty means "no Mercado Pago": purchases go through WhatsApp
  const mercadoPago = String(data.get("mercado_pago_url") ?? "").trim();
  if (mercadoPago && !isHttpUrl(mercadoPago)) return { ok: false, error: "El link de Mercado Pago debe comenzar con https://" };

  // One set of photos per product; the first one is the cover (portada)
  const gallery = [
    ...new Set(
      String(data.get("gallery") ?? "")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ];
  for (const url of gallery) {
    if (url.length > 1000 || !isImageUrl(url)) return { ok: false, error: `Dirección de imagen inválida: ${url}` };
  }
  if (gallery.length > 12) return { ok: false, error: "Cada producto admite hasta 12 fotos" };

  const sameGallery = gallery.join("\n") === base.gallery.map((image) => image.src).join("\n");

  // Real photos of the product in use, shown under the technical specifications
  const realPhotos = [...new Set(parseUrlList(String(data.get("real_photos") ?? "")))];
  for (const url of realPhotos) {
    if (url.length > 1000 || !isImageUrl(url)) return { ok: false, error: `Dirección de foto real inválida: ${url}` };
  }
  if (realPhotos.length > 24) return { ok: false, error: "Cada producto admite hasta 24 fotos reales" };

  const { error } = await supabase.from("product_overrides").upsert({
    slug,
    name: changed(text(data, "name", 120), base.name),
    tagline: changed(text(data, "tagline", 300), base.tagline),
    summary: changed(text(data, "summary", 1000), base.summary),
    card_summary: changed(text(data, "card_summary", 500), base.card.summary),
    home_summary: changed(text(data, "home_summary", 500), base.homeSummary),
    price: changed(price, base.price),
    discount_percent: discount || null,
    offer_label: text(data, "offer_label", 60),
    offer_ends_at: offerEndsAt,
    in_stock: changed(data.get("in_stock") === "on", base.inStock),
    mercado_pago_url: changed(mercadoPago, base.mercadoPagoUrl ?? ""),
    gallery: gallery.length && !sameGallery ? gallery : null,
    updated_at: new Date().toISOString(),
  });
  if (error) return { ok: false, error: `No se pudo guardar el producto: ${error.message}` };

  const photosKey = realPhotosKey(slug);
  const photosResult = realPhotos.length
    ? await supabase.from("site_content").upsert({ key: photosKey, value: realPhotos.join("\n"), updated_at: new Date().toISOString() })
    : await supabase.from("site_content").delete().eq("key", photosKey);
  if (photosResult.error) return { ok: false, error: `No se pudieron guardar las fotos reales: ${photosResult.error.message}` };

  updateTag(CMS_TAG);
  return { ok: true, message: "Producto guardado y publicado" };
}
