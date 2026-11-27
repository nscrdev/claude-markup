/** Names a session to the canvas page: twelve letters and digits, or empty. */
export type MarkupSession = string

declare module 'claude-code' {
  interface PluginState {
    markup: {
      /**
       * Names this session to the canvas page, so what the person sends from
       * the page comes back to the session that opened it. Empty until the
       * session first uses Markup.
       */
      session: MarkupSession
    }
  }
}
