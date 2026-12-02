import React from "react";
import { resolveAssetUrl } from "@/asset-url";
import { cn } from "@/lib/utils";

type DinarMarkProps = {
  size?: number;
  alt?: string;
  className?: string;
  priority?: boolean;
};

/** The single UI entry point for the DINAR vector mark. */
export function DinarMark({
  size = 38,
  alt = "",
  className,
  priority = false,
}: DinarMarkProps) {
  const webpSrc = size <= 224 ? resolveAssetUrl("/brand/jassimai-mark-224.webp") : undefined;
  return (
    <picture className="contents">
      {webpSrc && <source srcSet={webpSrc} type="image/webp" />}
      <img
        src={resolveAssetUrl("/brand/jassimai-mark.png")}
        width={size}
        height={size}
        alt={alt}
        draggable={false}
        loading={priority ? "eager" : undefined}
        fetchPriority={priority ? "high" : undefined}
        decoding={priority ? "sync" : "async"}
        className={cn("shrink-0 object-contain", className)}
      />
    </picture>
  );
}
/** Shared lockup; the mark and title never select a product mode or grant authority. */
export function DinarWordmark({ className }: { className?: string }) {
  return <span dir="ltr" className={cn("dinar-wordmark", className)}>Jassim<span>AI</span></span>;
}
