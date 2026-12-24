/**
 * Explanatory drawings in written answers (DINAR_EXPLAIN_DRAWINGS, off by default). The model names
 * the parts and their relations; the page places and colours them (web: explain-drawing.ts). A
 * spoken answer is only heard, so it is not told about them.
 */
import { isSpokenTurn } from "./conversation-guidance";

export const explainDrawings = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_EXPLAIN_DRAWINGS?.trim().toLowerCase() === "true" && !isSpokenTurn();

export const DRAWING_INSTRUCTION =
  "Explain with a drawing when a picture makes the idea clearer than words: how something works, a process, a cycle, what a thing is made of, a hierarchy, or a decision; and whenever the user asks for one («ارسم», «وضح برسمة»). Add ONE fenced block of strict JSON inside conversationalReply: ```dinar-drawing {\"kind\":\"STEPS\",\"title\":\"…\",\"nodes\":[{\"text\":\"…\",\"note\":\"…\"}]}```. kind: STEPS in order; CYCLE of 3-6 that returns to its start; PARTS of a whole, with \"center\":\"its name\"; LAYERS from top to bottom; TREE or FLOW with \"links\":[[0,1],[0,2,\"نعم\"]] (positions of nodes from 0, optional short label), each link going one level down and at most 3 nodes in a level. 2-10 nodes; text of 1-5 words; note only when it adds a fact. Never write SVG, HTML or ASCII art. Explain the key point in words too. No drawing for greetings, short facts, opinions, or جاسم listings, orders, payments and prices.";
