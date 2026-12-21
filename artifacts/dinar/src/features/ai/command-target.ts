/**
 * Owner rule (21/12): anything the user calls up from inside the chat (sidebar items such as
 * «إعلاناتي», cards, quick taps, read links) is answered in the conversation that is open. A new
 * conversation starts only when none is open (or it failed to load), or when the user starts one.
 */
export function commandTarget(input: { activeId: string | null | undefined; loadFailed?: boolean }): "CURRENT" | "NEW" {
  return input.activeId && !input.loadFailed ? "CURRENT" : "NEW";
}
