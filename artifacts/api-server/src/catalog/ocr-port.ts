/**
 * OCR port for scanned catalog pages.
 *
 * Two rules are structural, not configurable:
 *   1. No document leaves the machine. There is no cloud/paid OCR adapter here and no fallback to
 *      one: an unconfigured or unavailable engine produces a typed OCR_UNAVAILABLE result.
 *   2. The engine reads the model from a local directory (`DINAR_OCR_TESSDATA`); nothing is
 *      downloaded at request time.
 *
 * Two local engines, both reading `ara+eng`:
 *   - native Tesseract (`ocr-native.ts`) with the float `tessdata_best` models, page preparation
 *     and cell-by-cell table reading, used when the binary runs and `DINAR_OCR_TESSDATA_BEST` holds
 *     the models;
 *   - otherwise tesseract.js (WASM) with the integer `tessdata` models in `DINAR_OCR_TESSDATA`,
 *     imported lazily so the digital-PDF path never pays for it.
 * Neither is available → a normal, reported OCR_UNAVAILABLE.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { NATIVE_ENGINE_PREFIX, nativeModelsPresent, nativeTesseractPort, nativeTesseractVersion } from "./ocr-native";

export type OcrWord = { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } };
export type OcrPage = { page: number; text: string; words: OcrWord[]; meanConfidence: number };

export type OcrPort = {
  /** Identifier recorded in provenance, e.g. "tesseract.js/local/ara+eng". */
  readonly engine: string;
  readonly languages: readonly string[];
  /** `widthPoints`: the page width the image covers, so the engine can tell its resolution. */
  recognize(image: Uint8Array, page: number, hint?: { widthPoints?: number }): Promise<OcrPage>;
};

export type OcrUnavailable = {
  available: false;
  code: "OCR_UNAVAILABLE";
  /** Why, in a form safe to show a seller. */
  reason: string;
};

export type OcrResolution = { available: true; port: OcrPort } | OcrUnavailable;

const TESSERACT_LANGUAGES = ["ara", "eng"] as const;

/** Where the language models live; never a URL, never a provider credential. */
export function ocrModelDirectory(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const configured = env.DINAR_OCR_TESSDATA?.trim();
  return configured ? path.resolve(configured) : undefined;
}

/**
 * Resolves the OCR port from the environment. A test may inject its own port; production resolves
 * the local engine or reports OCR_UNAVAILABLE with the reason, and never reaches out to a service.
 */
export async function resolveOcrPort(input: {
  env?: NodeJS.ProcessEnv;
  injected?: OcrPort;
} = {}): Promise<OcrResolution> {
  if (input.injected) return { available: true, port: input.injected };
  const env = input.env ?? process.env;
  const native = await resolveNativePort(env);
  if (native) return { available: true, port: native };
  const directory = ocrModelDirectory(env);
  if (!directory) {
    return {
      available: false,
      code: "OCR_UNAVAILABLE",
      reason: "لم يُضبط مجلد نماذج OCR المحلي (DINAR_OCR_TESSDATA) — لا يوجد مزوّد خارجي بديل.",
    };
  }
  const missing = TESSERACT_LANGUAGES.filter((language) => !existsSync(path.join(directory, `${language}.traineddata`)));
  if (missing.length) {
    return {
      available: false,
      code: "OCR_UNAVAILABLE",
      reason: `نماذج OCR المحلية ناقصة: ${missing.map((language) => `${language}.traineddata`).join("، ")}.`,
    };
  }
  let module: typeof import("tesseract.js") | undefined;
  try {
    module = await import("tesseract.js");
  } catch {
    return {
      available: false,
      code: "OCR_UNAVAILABLE",
      reason: "محرّك OCR المحلي (tesseract.js) غير مثبّت في هذه البيئة.",
    };
  }
  return { available: true, port: localTesseractPort(module, directory) };
}

let nativeChecked: { key: string; ok: boolean } | undefined;
/** The native engine when its binary runs and the best models are present (checked once per setting). */
async function resolveNativePort(env: NodeJS.ProcessEnv): Promise<OcrPort | undefined> {
  const configured = env.DINAR_OCR_TESSDATA_BEST?.trim();
  if (!configured) return undefined;
  const directory = path.resolve(configured);
  if (!nativeModelsPresent(directory)) return undefined;
  const binary = env.DINAR_OCR_TESSERACT_BIN?.trim() || "tesseract";
  const key = `${binary}\0${directory}`;
  if (nativeChecked?.key !== key) nativeChecked = { key, ok: Boolean(await nativeTesseractVersion(binary)) };
  return nativeChecked.ok ? nativeTesseractPort(binary, directory) : undefined;
}

/**
 * tesseract.js is a worker-per-engine library; one worker is created per intake and terminated by
 * `dispose`. Coordinates are returned top-left origin (image space), which the layout module reads
 * with `yAxis: "down"`.
 */
function localTesseractPort(module: typeof import("tesseract.js"), directory: string): OcrPort & { dispose(): Promise<void> } {
  let worker: Awaited<ReturnType<typeof module.createWorker>> | undefined;
  const ready = async () => {
    if (!worker) {
      worker = await module.createWorker([...TESSERACT_LANGUAGES].join("+"), 1, {
        langPath: directory,
        cachePath: directory,
        gzip: false,
        logger: () => undefined,
      });
    }
    return worker;
  };
  return {
    engine: `tesseract.js/local/${TESSERACT_LANGUAGES.join("+")}`,
    languages: TESSERACT_LANGUAGES,
    async recognize(image: Uint8Array, page: number) {
      const active = await ready();
      // Word boxes are only computed when blocks are requested; the table reader needs them.
      const result = await active.recognize(Buffer.from(image), {}, { blocks: true, text: true });
      const data = result.data as unknown as {
        words?: OcrWord[];
        blocks?: { paragraphs?: { lines?: { words?: OcrWord[] }[] }[] }[];
      };
      const wordList: OcrWord[] = data.words?.length
        ? data.words
        : (data.blocks ?? [])
            .flatMap((block) => block.paragraphs ?? [])
            .flatMap((paragraph) => paragraph.lines ?? [])
            .flatMap((line) => line.words ?? []);
      const words: OcrWord[] = wordList.map((word) => ({
        text: word.text,
        confidence: Math.max(0, Math.min(1, word.confidence / 100)),
        bbox: { x0: word.bbox.x0, y0: word.bbox.y0, x1: word.bbox.x1, y1: word.bbox.y1 },
      }));
      return {
        page,
        text: result.data.text,
        words,
        meanConfidence: Math.max(0, Math.min(1, result.data.confidence / 100)),
      };
    },
    async dispose() {
      await worker?.terminate();
      worker = undefined;
    },
  };
}

/** Every adapter must declare where the document goes; only a local engine may answer. */
export function assertLocalOcrEngine(engine: string): void {
  if (!engine.startsWith("tesseract.js/local/") && !engine.startsWith(NATIVE_ENGINE_PREFIX)) {
    throw Object.assign(new Error("لا يُسمح بإرسال المستند إلى مزوّد OCR خارجي."), { status: 409, code: "EXTERNAL_OCR_FORBIDDEN" });
  }
}
