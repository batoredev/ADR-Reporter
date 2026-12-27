# Private PDF inspection for the hosted API

The Edge API sends the full PDF to this service for a page and resource check before accepting it. Use only an institution-approved host with an approved data path. Without a working inspector, hosted PDF uploads fail closed. JPG and PNG checks, and generating an approved report PDF, work independently.

## Run the service

Provision a separate high-entropy `PDF_INSPECTOR_TOKEN` of at least 32 ASCII characters in the service environment and Edge secrets. Keep it out of the browser, repository, command history and logs. From the repository root, with the variable already injected, run

```sh
docker build -f deploy/pdf-inspector/Dockerfile -t adr-pdf-inspector .
docker run --detach --name adr-pdf-inspector --restart unless-stopped --read-only --cap-drop ALL --security-opt no-new-privileges --memory 1g --memory-swap 1g --cpus 2 --pids-limit 96 --ulimit core=0 --env PDF_INSPECTOR_TOKEN --publish 127.0.0.1:8327:8327 adr-pdf-inspector
```

Keep the upstream HTTP port on loopback. Put a trusted HTTPS proxy on the same host. Restrict ingress to the API, limit the body to 10 MiB and disable caching, disk buffering, request body capture, authorization logging and response header logging. Deny outbound network access from the container. Keep automatic restart on (`--restart unless-stopped`): when the memory limit is reached the whole container is stopped, and without a restart every PDF is refused until somebody starts it. Monitor aggregate failures, timeouts, queue saturation and memory kills without document identifiers.

Set `PDF_INSPECTOR_URL=https://<approved-host>/inspect` in Edge secrets. The exact path is required. Redirects and query strings are refused. Preserve the bearer token, content type, raw request body and response headers `X-PDF-SHA256` and `X-PDF-Result`. The API verifies the digest against its own input before trusting a result.

Each parser handles one file, with an 8 second timeout and a 128 MiB V8 old-space limit. The container enforces the total memory limit, including native allocations. Two parsers can run at once and four more inspections can wait up to three seconds. Overload returns HTTP 503, and connections beyond 16 are closed. The API times out after 12 seconds. Existing upload limits remain 10 MiB and 20 pages per PDF.

## Acceptance and recovery

1. Test on staging using fictional documents. Confirm a valid two-page file, a 20-page file, a rejected 21-page file and a refused unreadable file. Check that refused files leave no upload or reading job.
2. Check that missing or incorrect credentials, downtime, redirects, an incorrect digest and saturation do not admit a PDF. Test JPG and PNG while the inspector is down.
3. Verify container memory enforcement and recovery on the target host. Confirm logs and temporary files contain no documents, tokens or patient details.
4. During an outage, use the manual form or clear page photos. Restore the last approved container and matching secrets, repeat the checks and retry refused uploads. Rotate the service and Edge secrets together.

For local development the Node API runs its own short-lived parser from the repository root. To test the HTTP adapter separately with fictional data, use Node 24 and `node --import tsx scripts/pdf-inspector.ts` with a disposable token. A local Node process alone does not impose the container memory limit.
