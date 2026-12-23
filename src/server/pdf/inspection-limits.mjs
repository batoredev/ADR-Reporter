/**
 * What counting a PDF's pages may cost. Real prescriptions and reports unpack a few hundred kilobytes and hold a few
 * thousand objects; a 10 MB file can be made to unpack to gigabytes or to claim millions of entries. Each unpacker
 * also costs a fixed amount, so many tiny packed parts add up. `values` counts every value and reference the library
 * reads (each becomes a record in memory). `searchedBytes` limits how far the library may search a damaged file for
 * the ends of packed parts, and `rereadBytes` how much it may go back over (real PDFs, also the official PvPI form
 * and browser prints, go back over at most about a quarter of their size; a damaged file could go back again and
 * again). `treeDepth` and `treeEntries` are far beyond any real page tree of up to 20 pages.
 */
export const PDF_LIMITS = {
  unpackedBytes: 32 * 1024 * 1024,
  perUnpacker: 16 * 1024,
  packingsInARow: 4,
  objects: 200_000,
  values: 300_000,
  searchedBytes: 32 * 1024 * 1024,
  rereadBytes: 16 * 1024 * 1024,
  treeDepth: 32,
  treeEntries: 1_000,
};

export const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const MAX_PDF_PAGES = 20;
