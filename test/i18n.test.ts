import assert from "node:assert/strict";
import { test } from "node:test";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { messages, rpcError, type Translate } from "../client/i18n";

const values = { total: 3, size: "1 MB", status: 404 };
const keys = Object.keys(messages.resources.en) as (keyof typeof messages.resources.en)[];
for (const locale of ["en", "ko", "fr"]) {
  test("all media labels and registered messages resolve in " + locale, () => {
    const runtime = new PluginTranslationRuntime({ getLocale: () => locale, subscribe: () => () => {} });
    try {
      const resource = messages.resources[locale === "ko" ? "ko" : "en"];
      assert.deepEqual(Object.keys(resource).sort(), [...keys].sort());
      for (const key of keys) {
        const expected = String(resource[key]).replace(/{{(\w+)}}/g, (_, name: keyof typeof values) => String(values[name]));
        assert.ok(expected.trim());
        assert.equal(runtime.t(messages, key, values), expected, key);
        assert.equal(runtime.resolve(messages.message(key, values)), expected, key);
      }
      const t: Translate = (key, ...args) => runtime.t(messages, key, ...args);
      assert.equal(rpcError(t, messages.resources.en.denied, "mediaFailed"), resource.denied);
      assert.equal(rpcError(t, "The server answered 404.", "documentFailed"), t("status", values));
      assert.equal(rpcError(t, new Error("unknown"), "loadFailed"), resource.loadFailed);
    } finally {
      runtime.dispose();
    }
  });
}
