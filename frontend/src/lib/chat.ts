export interface SavedMessage { role: "user" | "assistant"; content: string; tickers?: string[] }

export const CONTINUE_EVENT = "quantara:continue-chat"
export interface ContinueDetail { messages: SavedMessage[]; token: string | null }

/** Open the assistant on a saved chat. With its token (the viewer's own) new answers keep saving to it;
 * without (someone else's shared chat) they go to the viewer's own new copy. */
export function continueChat(messages: SavedMessage[], token: string | null) {
    window.dispatchEvent(new CustomEvent<ContinueDetail>(CONTINUE_EVENT, { detail: { messages, token } }))
}
