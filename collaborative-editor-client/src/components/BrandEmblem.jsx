export default function BrandEmblem({ className, alt = '' }) {
  return (
    <img
      className={className}
      src="/brand-icon.png"
      alt={alt}
      aria-hidden={alt ? undefined : 'true'}
    />
  );
}
