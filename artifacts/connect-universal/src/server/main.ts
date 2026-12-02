import { createLogger } from "../core/logger";
import { ConnectService } from "../service/connect-service";
import { CommerceEngine } from "../commerce/engine";
import { openDatabase } from "../store/db";
import { Vault } from "../vault/vault";
import { createHandler } from "./app";

const port = Number(process.env.PORT ?? 8787);
const logger = createLogger("server");
const db = openDatabase();
const vault = Vault.fromEnv();
const service = new ConnectService({ db, vault, logger });
const commerce = new CommerceEngine({ db });

const handler = createHandler({
  service,
  commerce,
  adminToken: process.env.CONNECT_ADMIN_TOKEN ?? "dev-token",
  allowTenantBootstrap: process.env.CONNECT_ALLOW_BOOTSTRAP === "1",
});

const server = Bun.serve({ port, hostname: "127.0.0.1", fetch: handler });
logger.info("connect listening", { url: `http://127.0.0.1:${server.port}` });
