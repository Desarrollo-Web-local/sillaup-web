import { formatPrice, salePrice, type Product } from "@/lib/products";

/** Prices are shown before VAT: this suffix goes next to every amount on the site. */
export const VAT_SUFFIX = "+ IVA";

/** Small "+ IVA" label placed right after a price. */
export function VatNote({ className = "" }: { className?: string }) {
  return <span className={`whitespace-nowrap font-bold text-[0.75em] opacity-80 ${className}`}>{VAT_SUFFIX}</span>;
}

/** A price as plain text, for buttons and messages: "$390.000 + IVA". */
export const priceText = (value: number) => `${formatPrice(value)} ${VAT_SUFFIX}`;

/** Price as shown on product cards: the sale price, with the regular one struck through during an offer, plus "+ IVA". */
export function CardPrice({ product }: { product: Product }) {
  if (!product.offer) {
    return (
      <span className="inline-flex items-baseline gap-1 whitespace-nowrap">
        {formatPrice(product.price)}
        <VatNote />
      </span>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
      <s className="opacity-60 font-semibold text-[0.85em]">{formatPrice(product.price)}</s>
      <span className="inline-flex items-baseline gap-1 whitespace-nowrap">
        {formatPrice(salePrice(product))}
        <VatNote />
      </span>
    </span>
  );
}

/** "Cyber Day -15%" ribbon for product cards; renders nothing without an offer. */
export function OfferBadge({ product, className = "" }: { product: Product; className?: string }) {
  if (!product.offer) return null;
  return (
    <span className={`inline-flex items-center gap-1 bg-error text-on-error text-xs font-extrabold uppercase tracking-wide px-2.5 py-1 rounded-full shadow-md ${className}`}>
      <span aria-hidden="true" className="material-symbols-outlined text-[13px]">sell</span>
      {product.offer.label} -{product.offer.discountPercent}%
    </span>
  );
}
