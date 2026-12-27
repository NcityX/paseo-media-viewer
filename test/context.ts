import type { PluginHandlerContext } from "@getpaseo/plugin/server";

export function context(cwd: string, ...targets: string[]) {
  return { paseo: { agents: { ref: (id: string) => ({
    cwd, timeline: { refetch: async () => ({
      entries: id === "chat" ? targets.map(target => ({
        item: { type: "assistant_message", text: `[media](${target})` },
      })) : [],
    }) },
  }) } } } as unknown as PluginHandlerContext;
}
