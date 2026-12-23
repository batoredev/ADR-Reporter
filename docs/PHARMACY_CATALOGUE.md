# Pharmacy catalogue comparison

The reviewer can compare a report with an approved local product export. The comparison is disabled until the website build has a configured SHA-256 digest. The browser reads the file locally. It does not upload the catalogue, send the case to a drug search service, edit the report, merge rows or approve a product.

## Prepare the export

1. Obtain a versioned product list from the institutional pharmacy and document the approving pharmacist, source, effective date and replacement schedule. Keep the approved file in controlled storage outside the repository. Exclude patient records, prescriptions, lot numbers and expiry dates of individual packs.
2. Follow the [fictional example](../tests/fixtures/fictional-pharmacy.json). The UTF-8 JSON file must have a source, version, validThrough date in YYYY-MM-DD format and 1 to 50,000 products. The file limit is 16 MiB. Each product needs a unique code, full printed label including variant, formulation in the form field, route, manufacturer, and 1 to 32 ingredient and strength pairs. Keep salts, units and denominators as printed. Preserve distinct marketed variants and their codes.
3. Validate the file locally with the command below. Inspect ambiguous labels with pharmacy staff. The command checks structure and the expiry date. A pharmacist still needs to validate the contents.

```sh
npx tsx scripts/check-pharmacy-catalogue.ts <path-to-approved-export.json>
```

4. Set the printed `NEXT_PUBLIC_PHARMACY_CATALOGUE_SHA256` value in the build environment and rebuild the static site. The digest is public. Only administrators responsible for the website build should change it. Distribute the same file to reviewers without reformatting it. Rebuild and redistribute when the pharmacy updates the list. Never configure the fictional test file for institutional use.

## Review an entry

Open **Report and evidence**, expand **Compare with the pharmacy catalogue** and select the approved file. A changed or expired file is rejected. Check its displayed source and version. The comparison uses the complete label or the report convention `Label (Ingredient amount + Ingredient amount)`. Case and spacing around numbers are normalized. The comparison keeps ingredient and amount pairs together and preserves the printed denominator. It does not infer an equivalent dose, convert salts or choose between multiple products that share a label.

Compare product code, formulation, release type, route and manufacturer with the original evidence. A matching transcription cannot establish which product was taken. Check batch and expiry against the pack itself. Missing information, alternate wording and unclear text require manual review. Raise a field-specific issue when clarification is needed. Only record a source check after examining the document.

## Retest

Run `npx vitest run tests/unit/product-reference.test.ts tests/unit/pack-score.test.ts`. For a disposable browser test only, use the digest of the fictional example and set `TEST_FICTIONAL_CATALOGUE=true` before the build and Playwright run. That workflow checks both the configured file and rejection of a modified file.
