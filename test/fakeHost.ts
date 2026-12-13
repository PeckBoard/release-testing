// Fake host functions for the component SDK (`setHostFunctionsForTesting`),
// so the tests drive real plugin code paths through `hostCall`. Each test
// declares only the host functions it cares about; an undeclared one answers
// `{}` (like the old fake). A handler may throw to simulate a failure or a
// denial (`denied: …`), which the SDK surfaces as a `HostError`.

import { setHostFunctionsForTesting } from "peckboard-plugin-sdk";

/// Every host call the code under test made, in order. Names keep the
/// `peckboard_` prefix the plugin uses (`peckboard_store_put`).
export const hostCalls: { name: string; input: any }[] = [];

let handlers: Record<string, (input: any) => unknown> = {};

/// The host functions the manifest's capabilities give the component (the
/// SDK normalizes names without the `peckboard_` prefix).
export const HOST_FUNCTIONS = [
  "store_put",
  "store_get",
  "store_list",
  "store_delete",
  "list_folders",
  "list_projects",
  "list_models",
  "exec",
  "orchestrate_create_session",
  "orchestrate_send",
  "orchestrate_terminate",
  "orchestrate_session_state",
  "create_card",
];

function install(): void {
  const table: Record<string, (input: string) => string> = {};
  for (const short of HOST_FUNCTIONS) {
    const name = `peckboard_${short}`;
    table[short] = (raw: string) => {
      const input = JSON.parse(raw || "{}");
      hostCalls.push({ name, input });
      const h = handlers[name];
      return JSON.stringify(h ? h(input) : {});
    };
  }
  setHostFunctionsForTesting(table);
}

install();

/// Replace the declared host functions and clear the call log.
export function setHandlers(next: Record<string, (input: any) => unknown>): void {
  handlers = next;
  hostCalls.length = 0;
  install();
}

/// Host functions for the plugin document store, backed by a plain object.
/// Keys are `<collection>/<key>`.
export function docStore(seed: Record<string, unknown> = {}): {
  docs: Record<string, unknown>;
  handlers: Record<string, (input: any) => unknown>;
} {
  const docs: Record<string, unknown> = { ...seed };
  return {
    docs,
    handlers: {
      peckboard_store_get: ({ collection, key }: any) => ({
        value: docs[`${collection}/${key}`] ?? null,
      }),
      peckboard_store_put: ({ collection, key, data }: any) => {
        docs[`${collection}/${key}`] = JSON.parse(JSON.stringify(data));
        return {};
      },
      peckboard_store_list: ({ collection }: any) => ({
        items: Object.entries(docs)
          .filter(([k]) => k.startsWith(`${collection}/`))
          .map(([k, value]) => ({ key: k.slice(collection.length + 1), value })),
      }),
      peckboard_store_delete: ({ collection, key }: any) => {
        delete docs[`${collection}/${key}`];
        return {};
      },
    },
  };
}
