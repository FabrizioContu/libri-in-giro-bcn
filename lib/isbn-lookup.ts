import {
  TIMEOUT_MS,
  errorMessage,
  fetchOpenLibrary,
  openLibraryHeaders,
  withGoogleBooksKey,
} from "./book-apis";

export const ISBN13_RE = /^97[89]\d{10}$/;

export interface IsbnLookupResult {
  titolo: string;
  autore: string;
  copertina_url: string | null;
}

// Senza ?default=false Open Library risponde 200 con un GIF trasparente 1x1
// quando la copertina non esiste: il form mostrava "Copertina dall'ISBN" vuota.
// Con default=false risponde 404, e il 302 verso archive.org indica che esiste.
async function openLibraryCover(isbn: string): Promise<string | null> {
  const url = `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`;
  try {
    const res = await fetch(url, {
      method: "HEAD",
      redirect: "manual",
      headers: openLibraryHeaders(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return res.status >= 200 && res.status < 400 ? url : null;
  } catch {
    return null;
  }
}

async function fromOpenLibrary(isbn: string): Promise<IsbnLookupResult | null> {
  const res = await fetchOpenLibrary(
    `https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`
  );
  if (!res.ok) throw new Error(`Open Library ${res.status}`);
  const book = (await res.json())[`ISBN:${isbn}`];
  if (!book) return null;
  return {
    titolo: book.title ?? "",
    autore: book.authors?.[0]?.name ?? "",
    // ISBN-based cover URL is more reliable than the OLID-based one returned by the API
    copertina_url: await openLibraryCover(isbn),
  };
}

async function fromGoogleBooks(isbn: string): Promise<IsbnLookupResult | null> {
  const res = await fetch(
    withGoogleBooksKey(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`),
    { signal: AbortSignal.timeout(TIMEOUT_MS) }
  );
  if (!res.ok) throw new Error(`Google Books ${res.status}`);
  const book = (await res.json()).items?.[0]?.volumeInfo;
  if (!book) return null;
  return {
    titolo: book.title ?? "",
    autore: book.authors?.[0] ?? "",
    copertina_url: book.imageLinks?.thumbnail?.replace("http:", "https:") ?? null,
  };
}

// Nomi espliciti: in produzione il bundle server è minificato e fn.name non dice nulla.
const SOURCES = [
  { name: "Open Library", lookup: fromOpenLibrary },
  { name: "Google Books", lookup: fromGoogleBooks },
];

// Ritorna null se nessuna fonte conosce l'ISBN. Lancia solo se TUTTE le fonti
// sono in errore: Google Books senza API key va spesso in 429 (quota condivisa)
// e un "riprova" lì non servirebbe a nulla.
export async function lookupBookByIsbn(isbn: string): Promise<IsbnLookupResult | null> {
  let failures = 0;
  for (const { name, lookup } of SOURCES) {
    try {
      const book = await lookup(isbn);
      if (book) return book;
    } catch (err) {
      failures++;
      // Senza questo log un 502 in produzione non dice quale fonte è caduta né perché.
      console.warn(`[isbn-lookup] ${name} failed for ${isbn}: ${errorMessage(err)}`);
    }
  }
  if (failures === SOURCES.length) throw new Error("All ISBN sources failed");
  return null;
}
