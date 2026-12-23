# Deploy the AI update to the existing Supabase project

Before enabling hosted PDF uploads, deploy and verify the [private PDF inspector](../deploy/pdf-inspector/README.md).
Configure `PDF_INSPECTOR_URL` and `PDF_INSPECTOR_TOKEN` in Edge secrets. A missing or unreachable inspector
blocks PDF uploads. JPG and PNG uploads remain available. An API health check alone does not test inspection.

For multilingual report output, publish the [reporting fonts](PDF_LANGUAGES.md) with the static site before
deploying the API. Check the five script samples through a fresh Edge instance and download the approved PDF.

First apply the schema through 007 and configure the worker in 008. Run
`supabase/migrations/009_learning_examples.sql` in the SQL editor before deploying the new API.
It records the Prisma migration and restricts Data API access. Keep `LEARN_FROM_REPORTS=off`.
Run the following commands in PowerShell from this project.

These commands pin Supabase CLI 2.106.0, whose configuration template was checked against `supabase/config.toml`.

```powershell
Set-Location "C:\Users\sriva\Desktop\ADR-Reporter"

npx supabase@2.106.0 login
npx supabase@2.106.0 link --project-ref keoojymdmpnrwlmngaro

npm run build:api

npx supabase@2.106.0 secrets set --env-file supabase/.env.ai --project-ref keoojymdmpnrwlmngaro

npx supabase@2.106.0 functions deploy api --project-ref keoojymdmpnrwlmngaro --no-verify-jwt --use-api

Invoke-RestMethod "https://keoojymdmpnrwlmngaro.supabase.co/functions/v1/api/health"
```

The health check should return `ok: true`. Prepare the private `supabase/.env.ai` file outside source control.
Keep the injected database connection out of it. Explicitly set `DEMO_MODE=false`, `AI_PROVIDER=none` and
`LEARN_FROM_REPORTS=off` for an institutional test. Review existing secrets, including any provider overrides.
Only enable an approved provider after reviewing where each document type is sent.

A successful health check only confirms that a function is responding. It does not confirm that the latest deploy
succeeded; a failed deploy leaves the previous function running.

If a CLI command reports `401: Invalid access token`, sign in again and verify account access before deploying:

```powershell
npx supabase@2.106.0 login
npx supabase@2.106.0 projects list
```

Complete the Supabase account login in the browser, then rerun the secrets and function-deploy commands above.
The configuration is compatible with this CLI version: the email test server section is `[inbucket]`, and the
optional `orioledb_version` setting belongs under `[experimental]`.

The `--use-api` option bundles on Supabase's servers without Docker. `--no-verify-jwt` lets the application's own
session-token authentication handle protected routes. The public health endpoint requires no login.
See the [Supabase CLI reference](https://supabase.com/docs/reference/cli/supabase-functions-deploy) and
[secret-file instructions](https://supabase.com/docs/guides/functions/secrets).

Optional verification commands:

```powershell
npx supabase@2.106.0 functions list --project-ref keoojymdmpnrwlmngaro
npx supabase@2.106.0 secrets list --project-ref keoojymdmpnrwlmngaro
```

Stage the API and website from the same revision. Publish the frontend through Cloudflare Pages with build command
`npm run build` and output directory `out`. Verify the API address in `.env.production`. If the
[pharmacy catalogue](PHARMACY_CATALOGUE.md) is enabled, set the approved digest before this build.
Refresh existing sessions and test a submission, a return, resubmission, approval and PDF download with fictional data.
Older review clients omit the required report version and the updated API will reject their decisions.

For local development, `.env.development` points at `http://localhost:8000/api`. The backend runs with `npm run dev:api`
and the frontend with `npm run dev` in a separate terminal. Restart the frontend after changing its public API address.
