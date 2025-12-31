import express from "express";
import morgan from "morgan";
import path from "node:path";

import { apiRouter } from "./router.js";
import { getAuthSecret, getAdminCredentials } from "./adminAuth.js";

const app = express();
app.disable("x-powered-by");

// Fail fast on unsafe production defaults.
// These will throw in NODE_ENV=production if misconfigured.
getAuthSecret();
getAdminCredentials();

app.use(morgan("tiny"));
app.use(express.json({ limit: "2mb" }));

app.use("/api", apiRouter);

const publicDir = path.resolve(process.cwd(), "public");
app.use(express.static(publicDir));

app.get("*", (req, res) => {
  res.sendFile(path.join(publicDir, "index.html"));
});

const port = Number(process.env.PORT || 8080);
app.listen(port, () => {
  // eslint-disable-next-line no-console
  console.log(`ogp-platform-admin listening on :${port}`);
});
