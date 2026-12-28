import type { AiMessage } from "./ai-api";

/** The longest reply that goes with its card. A longer one is an answer to read, and stays. */
const CARD_WORDS = 280;

type Surface = { surface?: unknown; promotion?: { jassimBird?: { kind?: string; card?: { id?: string } } } };

const surfaces = (message: AiMessage) => message.blocks.filter((block) => block.type === "SURFACE");
/** A card to act on. Search results are what the person is browsing, so they are never one of these. */
const isCard = (message: AiMessage) => message.role === "ASSISTANT" && surfaces(message).length > 0 && surfaces(message).length === message.blocks.length;

/** The merchant's bird campaign a message shows, if that is all it shows. */
function birdCampaign(message: AiMessage): string | undefined {
  if (!isCard(message)) return undefined;
  const bird = (surfaces(message)[0]!.payload as Surface).promotion?.jassimBird;
  return bird?.kind === "MERCHANT" ? bird.card?.id : undefined;
}

/**
 * A button pressed in a card changes that card: the answer's card takes its place, and neither the old
 * card nor the button's words stay behind. The same campaign, changed from the composer, is also one card.
 * Only the drawing changes: every message stays in the conversation. An action that was carried out
 * (a receipt) and an answer in words keep their place.
 *
 * GONE: not drawn at all. WORDS: the message without its cards.
 */
export function replacedTurns(messages: AiMessage[], answering = false): Map<string, "GONE" | "WORDS"> {
  const out = new Map<string, "GONE" | "WORDS">();
  const replace = (card: AiMessage) => {
    if (card.receipts?.length) return false;
    out.set(card.id, card.body.length > CARD_WORDS && !birdCampaign(card) ? "WORDS" : "GONE");
    return true;
  };
  messages.forEach((press, index) => {
    if (press.role !== "USER" || !press.fromCard) return;
    const card = messages.slice(0, index).find((message) => message.id === press.fromCard);
    if (!card || !isCard(card)) return;
    const answer = messages[index + 1];
    // While the answer is on its way the card stays, and the button's words are not shown as a message.
    if (answering && (!answer || (index + 2 === messages.length && !answer.blocks.length && !answer.body))) out.set(press.id, "GONE");
    else if (answer && isCard(answer) && replace(card)) out.set(press.id, "GONE");
  });
  const newest = new Map<string, string>();
  for (const message of messages) {
    const id = birdCampaign(message);
    if (id) newest.set(id, message.id);
  }
  for (const message of messages) {
    const id = birdCampaign(message);
    if (id && newest.get(id) !== message.id) replace(message);
  }
  return out;
}
