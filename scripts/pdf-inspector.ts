import { createInspectionService } from "../src/server/pdf/inspection-service";

const port = Number(process.env.PDF_INSPECTOR_PORT ?? "8327");
const host = process.env.PDF_INSPECTOR_HOST ?? "127.0.0.1";
const service = createInspectionService(process.env.PDF_INSPECTOR_TOKEN ?? "");
service.maxConnections = 16;
service.listen(port, host, () => console.log("PDF inspector listening on", host, port));
