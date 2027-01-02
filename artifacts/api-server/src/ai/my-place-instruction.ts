/** The feature's switch and its fixed texts, without the database (lib/my-place.ts holds the rest). */
export const myPlaceEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_MY_PLACE?.trim().toLowerCase() === "true";

/** The page draws it as a consent button (dinar/features/place); it carries nothing. */
export const PLACE_FENCE = "```dinar-place\n{}\n```";
/** The page sends it after saving inside a conversation, so the step that needed the place goes on. */
export const placeSaved = (message: string) => /^\s*حفظت موقعي، أكمل\s*$/u.test(message);
export const PLACE_INSTRUCTION =
  "Place: dinar_data.userPlace is the user's own general area, saved with their consent. When a place matters (nearby shops, delivery, selling, services, prices), use it at once without asking, say you used it, and suggest the one next step that fits. If userPlace is null and the answer truly depends on where they are, answer what you can, then end with ```dinar-place\\n{}\\n``` once: the page shows a button that asks for consent. Never ask for a street address or coordinates, and never guess a place.";
