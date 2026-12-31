import { useEffect, useState } from "react";

interface AuthenticatedVideoProps {
  src: string;
  className?: string;
  playsInline?: boolean;
  preload?: "none" | "metadata" | "auto";
}

/** Loads protected video bytes through the app's authenticated fetch wrapper. */
export function AuthenticatedVideo({ src, className, playsInline = false, preload = "metadata" }: AuthenticatedVideoProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    const controller = new AbortController();

    setLoading(true);
    setError(null);
    setObjectUrl(null);

    fetch(src, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          const payload = await response.json().catch(() => null);
          throw new Error(payload?.message || `Gagal memuat video (${response.status})`);
        }
        return response.blob();
      })
      .then((blob) => {
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setObjectUrl(createdUrl);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (!active || (reason instanceof DOMException && reason.name === "AbortError")) return;
        setError(reason instanceof Error ? reason.message : "Gagal memuat video.");
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [src]);

  if (error) return <div className="visit-empty-note" role="alert">{error}</div>;
  return <>
    {loading && <div className="visit-empty-note" role="status">Memuat video evidence…</div>}
    {objectUrl && <video className={className} controls playsInline={playsInline} preload={preload} src={objectUrl}>Browser tidak mendukung pemutaran video.</video>}
  </>;
}
