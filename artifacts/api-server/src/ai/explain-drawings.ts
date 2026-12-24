/**
 * Explanatory drawings in written answers (DINAR_EXPLAIN_DRAWINGS, off by default). The model names
 * the parts and their relations; the page places and colours them (web: explain-drawing.ts). A
 * spoken answer is only heard, so it is not told about them.
 */
import { isSpokenTurn } from "./conversation-guidance";

export const explainDrawings = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_EXPLAIN_DRAWINGS?.trim().toLowerCase() === "true" && !isSpokenTurn();

export const DRAWING_INSTRUCTION =
  "Explain with a drawing when a picture makes the idea clearer than words: how something works, a process, a cycle, what a thing is made of, a hierarchy, or a decision; and whenever the user asks for one («ارسم», «وضح برسمة»). Add ONE fenced block of strict JSON inside conversationalReply: ```dinar-drawing {\"kind\":\"STEPS\",\"title\":\"…\",\"nodes\":[{\"text\":\"…\",\"note\":\"…\"}]}```. kind: STEPS in order; CYCLE of 3-6 that returns to its start; PARTS of a whole, with \"center\":\"its name\"; LAYERS from top to bottom; TREE or FLOW with \"links\":[[0,1],[0,2,\"نعم\"]] (positions of nodes from 0, optional short label), each link going one level down and at most 3 nodes in a level. 2-10 nodes; text of 1-5 words; note only when it adds a fact. Never write SVG, HTML or ASCII art. Explain the key point in words too. No drawing for greetings, short facts, opinions, or جاسم listings, orders, payments and prices.";

/** Drawn formulas and the bundle card (DINAR_RICH_ANSWERS, off by default); web: math-text.ts, AnswerCards.tsx. */
export const richAnswers = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_RICH_ANSWERS?.trim().toLowerCase() === "true" && !isSpokenTurn();

export const RICH_ANSWER_INSTRUCTION =
  "Formulas: put every fraction, power, root or equation of a mathematical or scientific answer between single dollar signs in plain notation without backslashes, e.g. $3/4$, $x^2 + 5x = 6$, $(a+b)/(c-d)$, $sqrt(16) = 4$; an important one alone on its line between $$ and $$. No Arabic words inside; write the unit outside. Do not use dollar signs for ordinary numbers or prices. " +
  "Bundle: when the user wants several things together for one purpose or budget (a PC build, room furniture, a trip's kit), add ONE fenced block of strict JSON inside conversationalReply: ```dinar-bundle {\"title\":\"…\",\"currency\":\"د.أ\",\"budget\":500,\"items\":[{\"name\":\"…\",\"price\":120,\"quantity\":1,\"note\":\"…\"}]}```: 2-12 items, price is the approximate price of ONE as a number, budget only if the user gave one. The page adds up the total: never write a total or remaining amount yourself, in the block or in words, and keep the items within the budget. Never use it for جاسم listings, carts or orders.";

/** A short form of tappable questions before a search or a recommendation (DINAR_ANSWER_FORM, off by default). */
export const answerForm = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_ANSWER_FORM?.trim().toLowerCase() === "true" && !isSpokenTurn();

export const ANSWER_FORM_INSTRUCTION =
  "Form: when the user asks for a gift, a recommendation, a plan or a search whose answer depends on two or more things they did not say (budget, who it is for, place, taste, size), do not guess and do not ask one by one: write one short sentence, then ONE fenced block of strict JSON inside conversationalReply: ```dinar-form {\"title\":\"…\",\"submit\":\"ابحث\",\"fields\":[{\"label\":\"الميزانية\",\"options\":[\"أقل من 20 د.أ\",\"20-50 د.أ\"],\"multiple\":false}]}```: 2-4 fields of 2-6 options of 1-4 words. The page adds a box for other details. Use it at most once for a request: after the user answers, or if they already said enough or want it fast, answer at once with what you know. With one missing thing ask it in words. Never ask in a form for a name, phone, address, password, payment or health details, and never use it to publish, order or pay.";
