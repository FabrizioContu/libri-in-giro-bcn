import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import nextConfig from "@/next.config";
import { lookupBookByIsbn, ISBN13_RE } from "@/lib/isbn-lookup";

const ISBN = "9788804668237";

const ok = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) });
const fail = (status: number) => ({ ok: false, status, json: () => Promise.resolve({}) });
// Risposte alla HEAD di verifica copertina (covers.openlibrary.org ?default=false)
const coverExists = { ok: false, status: 302 };
const coverMissing = { ok: false, status: 404 };
const googleBook = ok({ items: [{ volumeInfo: { title: "T", authors: ["A"] } }] });

describe("lookupBookByIsbn", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns Open Library data with the verified ISBN-based cover", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        ok({ [`ISBN:${ISBN}`]: { title: "Il nome della rosa", authors: [{ name: "Umberto Eco" }] } })
      )
      .mockResolvedValueOnce(coverExists);
    vi.stubGlobal("fetch", fetchMock);

    expect(await lookupBookByIsbn(ISBN)).toEqual({
      titolo: "Il nome della rosa",
      autore: "Umberto Eco",
      copertina_url: `https://covers.openlibrary.org/b/isbn/${ISBN}-L.jpg?default=false`,
    });
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: "HEAD", redirect: "manual" });
  });

  it("returns no cover when Open Library has none (instead of the blank 1x1 GIF)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockResolvedValueOnce(ok({ [`ISBN:${ISBN}`]: { title: "T", authors: [{ name: "A" }] } }))
        .mockResolvedValueOnce(coverMissing)
    );

    expect((await lookupBookByIsbn(ISBN))?.copertina_url).toBeNull();
  });

  it("falls back to Google Books and upgrades the thumbnail to https", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockResolvedValueOnce(ok({}))
        .mockResolvedValueOnce(
          ok({
            items: [
              {
                volumeInfo: {
                  title: "Sei personaggi",
                  authors: ["Pirandello"],
                  imageLinks: { thumbnail: "http://books.google.com/thumb.jpg" },
                },
              },
            ],
          })
        )
    );

    expect(await lookupBookByIsbn(ISBN)).toEqual({
      titolo: "Sei personaggi",
      autore: "Pirandello",
      copertina_url: "https://books.google.com/thumb.jpg",
    });
  });

  it("returns null when neither source knows the ISBN", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(ok({})).mockResolvedValueOnce(ok({ items: [] }))
    );

    expect(await lookupBookByIsbn(ISBN)).toBeNull();
  });

  it("treats a failing fallback as not-found when Open Library answered (Google 429)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockResolvedValueOnce(ok({}))
        .mockResolvedValueOnce({ ok: false, status: 429, json: () => Promise.resolve({}) })
    );

    expect(await lookupBookByIsbn(ISBN)).toBeNull();
  });

  it("still uses Google Books when Open Library is down (after its retry)", async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error("timeout"))
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(googleBook);
    vi.stubGlobal("fetch", fetchMock);

    expect(await lookupBookByIsbn(ISBN)).toEqual({ titolo: "T", autore: "A", copertina_url: null });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("retries Open Library once on a transient failure", async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(ok({ [`ISBN:${ISBN}`]: { title: "T", authors: [{ name: "A" }] } }))
      .mockResolvedValueOnce(coverMissing);
    vi.stubGlobal("fetch", fetchMock);

    expect(await lookupBookByIsbn(ISBN)).toEqual({ titolo: "T", autore: "A", copertina_url: null });
    expect(fetchMock.mock.calls[0][0]).toBe(fetchMock.mock.calls[1][0]);
  });

  it("retries Open Library on 5xx but not on 4xx", async () => {
    const on5xx = vi.fn()
      .mockResolvedValueOnce(fail(503))
      .mockResolvedValueOnce(ok({}))
      .mockResolvedValueOnce(ok({ items: [] }));
    vi.stubGlobal("fetch", on5xx);
    await lookupBookByIsbn(ISBN);
    expect(on5xx.mock.calls.filter(([url]) => String(url).includes("openlibrary.org"))).toHaveLength(2);

    const on4xx = vi.fn().mockResolvedValueOnce(fail(429)).mockResolvedValueOnce(googleBook);
    vi.stubGlobal("fetch", on4xx);
    expect(await lookupBookByIsbn(ISBN)).toMatchObject({ titolo: "T" });
    expect(on4xx.mock.calls.filter(([url]) => String(url).includes("openlibrary.org"))).toHaveLength(1);
  });

  it("identifies the app to Open Library with a User-Agent", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(ok({ [`ISBN:${ISBN}`]: { title: "T", authors: [] } }))
      .mockResolvedValueOnce(coverExists);
    vi.stubGlobal("fetch", fetchMock);

    await lookupBookByIsbn(ISBN);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init.headers["User-Agent"]).toMatch(/^LibriInGiroBCN\/1\.0 \(\+https?:\/\/.+\)$/);
    }
  });

  it("sends GOOGLE_BOOKS_API_KEY to Google Books only when it is set", async () => {
    const withKey = vi.fn().mockResolvedValueOnce(ok({})).mockResolvedValueOnce(ok({ items: [] }));
    vi.stubGlobal("fetch", withKey);
    vi.stubEnv("GOOGLE_BOOKS_API_KEY", "k3y/+");
    await lookupBookByIsbn(ISBN);
    expect(withKey.mock.calls[1][0]).toMatch(/^https:\/\/www\.googleapis\.com\/.+&key=k3y%2F%2B$/);
    expect(withKey.mock.calls[0][0]).not.toContain("key=");

    vi.unstubAllEnvs();
    const withoutKey = vi.fn().mockResolvedValueOnce(ok({})).mockResolvedValueOnce(ok({ items: [] }));
    vi.stubGlobal("fetch", withoutKey);
    await lookupBookByIsbn(ISBN);
    expect(withoutKey.mock.calls[1][0]).not.toContain("key=");
  });

  it("logs which source failed and why, without leaking the API key", async () => {
    vi.stubEnv("GOOGLE_BOOKS_API_KEY", "secret-key");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(fail(503)).mockResolvedValueOnce(fail(503)).mockResolvedValueOnce(fail(429))
    );

    await expect(lookupBookByIsbn(ISBN)).rejects.toThrow();
    const logs = vi.mocked(console.warn).mock.calls.map((args) => args.join(" "));
    expect(logs).toEqual([
      `[isbn-lookup] Open Library failed for ${ISBN}: Open Library 503`,
      `[isbn-lookup] Google Books failed for ${ISBN}: Google Books 429`,
    ]);
    expect(logs.join("\n")).not.toContain("secret-key");
  });

  it("throws only when every source fails, so callers can tell it apart from not-found", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 503, json: () => Promise.resolve({}) })
    );

    await expect(lookupBookByIsbn(ISBN)).rejects.toThrow();
  });

  it("produces cover URLs only from hosts allowlisted for next/image", async () => {
    const allowed = new Set((nextConfig.images?.remotePatterns ?? []).map((p) => p.hostname));

    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockResolvedValueOnce(ok({ [`ISBN:${ISBN}`]: { title: "t", authors: [] } }))
        .mockResolvedValueOnce(coverExists)
    );
    const ol = await lookupBookByIsbn(ISBN);
    expect(allowed.has(new URL(ol!.copertina_url!).hostname)).toBe(true);

    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockResolvedValueOnce(ok({}))
        .mockResolvedValueOnce(
          ok({ items: [{ volumeInfo: { title: "t", imageLinks: { thumbnail: "http://books.google.com/x" } } }] })
        )
    );
    const gb = await lookupBookByIsbn(ISBN);
    expect(allowed.has(new URL(gb!.copertina_url!).hostname)).toBe(true);
  });
});

describe("ISBN13_RE", () => {
  it.each(["9788804668237", "9791032305690"])("accepts %s", (isbn) => {
    expect(ISBN13_RE.test(isbn)).toBe(true);
  });

  it.each(["880466823X", "1234567890123", "978880466823", "97888046682370"])("rejects %s", (isbn) => {
    expect(ISBN13_RE.test(isbn)).toBe(false);
  });
});
