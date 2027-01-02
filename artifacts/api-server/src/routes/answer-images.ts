/** Pictures of a general answer, fetched by the server for a signed-in user (ai/answer-images.ts). */
import { Router } from "express";
import { answerImages, readAnswerImage } from "../ai/answer-images";
import { requireAuth } from "../lib/auth";

const router = Router();
router.get("/ai/answer-images/:token", requireAuth, async (req, res): Promise<void> => {
  const image = answerImages() ? await readAnswerImage(String(req.params.token)) : "NOT_FOUND";
  if (typeof image === "string") {
    res.setHeader("Cache-Control", "no-store");
    res.status(image === "BUSY" ? 503 : 404).json({ error: "الصورة غير متاحة." });
    return;
  }
  res.setHeader("Content-Type", image.type);
  res.setHeader("Cache-Control", "private, max-age=604800, immutable");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.end(image.body);
});
export default router;
