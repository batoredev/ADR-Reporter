# Checking multilingual report PDFs

The report generator sends a field containing Kannada, Devanagari, Tamil, Telugu or Malayalam to a labelled continuation sheet. The corresponding form box points to the continuation. English, numbers and units stay with the entry. HarfBuzz shapes the original text. Each embedded PDF character represents a shaped cluster with a Unicode mapping so the reader can recover the original letters.

## Deployment

1. Use the pinned Node and Deno dependencies. The API uses [HarfBuzz.js](https://github.com/harfbuzz/harfbuzzjs) 1.6.4. The static website includes the Noto fonts and their individual SIL Open Font Licenses in [public/indic](../public/indic). The original font files come from the Google Fonts collections for [Kannada](https://github.com/google/fonts/tree/main/ofl/notosanskannada), [Devanagari](https://github.com/google/fonts/tree/main/ofl/notosansdevanagari), [Tamil](https://github.com/google/fonts/tree/main/ofl/notosanstamil), [Telugu](https://github.com/google/fonts/tree/main/ofl/notosanstelugu) and [Malayalam](https://github.com/google/fonts/tree/main/ofl/notosansmalayalam).
2. Publish the website before the API. Make the unmodified files available under `/indic/<script>.ttf` on the origin of `FORM_TEMPLATE_URL`. File names start with a capital letter. Serve the font bytes directly without redirects. Check that a missing file returns an error instead of the app HTML.
3. The API requests only the font files for scripts used in a report and checks each SHA-256 digest in [indic-text.ts](../src/server/pdf/indic-text.ts). No document text or case identifier is included in an asset request. The app retains fonts in memory across requests. Test cold starts separately. Release font upgrades with reviewed hashes, a matching API and site, and renewed visual checks.
4. Unsupported characters, absent glyphs and font failures must prevent approval and preserve the original entry. Keep a manual reporting route for other scripts. Do not delete text to get a PDF.

## Acceptance

Use fictional cases on staging. Have readers fluent in the relevant languages inspect both the downloaded PDF and a printout on the intended equipment. Include long unbroken words, vowel signs, conjuncts, local digits, English brand names, decimals, units and denominators.

| Check | Expected result |
| --- | --- |
| Place local text in the reaction, address and first and fifth medicine | The first page points to labelled entries. The entire field is present in the right place on the continuation sheet. |
| Enter two different strengths and lots | Both entries remain distinct. Compare every digit, decimal point, unit and printed denominator against the frozen report. |
| Use an unavailable or altered font on a fresh instance | The affected report stays under review. A plain English report can still generate a PDF. |
| Approve, close the browser and download again | The SHA-256 digest matches the approved version. Text remains readable and the protected boxes remain empty. |
| Test a cold instance with all five scripts | Record CPU, wall time and memory. Check timeout, fallback and recovery on the actual service. |

Record the deployment identifiers, sample IDs, readers, devices, printer, problems and date of sign-off. Automated checks exercise generated text, line wrapping, font failure, approval and stored bytes. They cannot certify the clinical content, native spelling or the printer.
