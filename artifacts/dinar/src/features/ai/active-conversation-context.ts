import { createContext } from "react";

/** The conversation whose messages are on screen (for device acknowledgements). */
export const ActiveConversationContext = createContext<string | undefined>(undefined);

/** The composer listens for this event and sends the text as the user's next message. */
export const COMPOSE_EVENT = "dinar:compose";
