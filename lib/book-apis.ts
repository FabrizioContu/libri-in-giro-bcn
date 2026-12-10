// Regole comuni per le chiamate server-side a Open Library e Google Books.

export const TIMEOUT_MS = 5000;
const RETRY_DELAY_MS = 250;
const OPEN_LIBRARY_ATTEMPTS = 2;

// Open Library chiede un User-Agent che identifichi l'app: le richieste anonime
// hanno il limite più basso, e da Vercel l'IP è condiviso con molti altri.
export function openLibraryHeaders(): Record<string, string> {
  const site = process.env.NEXT_PUBLIC_SITE_URL ?? "https://libri-in-giro-bcn.vercel.app";
  return { "User-Agent": `LibriInGiroBCN/1.0 (+${site})` };
}

// Senza key Google Books usa la quota condivisa da tutti i client anonimi ed è
// quasi sempre in 429. Con GOOGLE_BOOKS_API_KEY (solo server) la quota è nostra.
export function withGoogleBooksKey(url: string): string {
  const key = process.env.GOOGLE_BOOKS_API_KEY;
  return key ? `${url}&key=${encodeURIComponent(key)}` : url;
}

// Un retry solo su errore di rete/timeout o 5xx: sono i blip passeggeri che
// mostravano "Errore durante la ricerca". Un 4xx non migliora riprovando subito.
export async function fetchOpenLibrary(url: string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const last = attempt === OPEN_LIBRARY_ATTEMPTS;
    try {
      const res = await fetch(url, {
        ...init,
        headers: openLibraryHeaders(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status < 500 || last) return res;
    } catch (err) {
      if (last) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
  }
}

// Mai loggare URL o oggetti errore interi: l'URL di Google può contenere la key.
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
