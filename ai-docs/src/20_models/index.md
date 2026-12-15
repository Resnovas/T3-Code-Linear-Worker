## Model list

`buildCatalog` in `src/catalog.ts` turns T3's `orchestrator_capabilities` answer into the entries of Linear's model picker. It is pure, so it is tested without T3.

- Providers with a non-empty `constraints` list are skipped.
- `T3_LINEAR_MODELS=favorites` (the default) offers each provider's favourite models, or its first model when it has none. `all` offers every model.
- An entry's value is `<providerInstanceId>/<modelId>` and its name `<displayName> - <label or id>`. T3 sends `displayName: null` for an unnamed instance; the instance id stands in. Each model option whose values are only `true` and `false` adds a variant entry: value `+<optionId>`, name `+ <Humanised option>`.
- Values are unique. Values and names are at most 256 characters, and there are at most 100 entries, favourites first. `dropped` names every entry left out and why; `doctor` prints it.
- Effort comes from the model option whose id contains `effort` or equals `thought_level`. Only values that normalise to the worker's eight names (none, minimal, low, medium, high, xhigh, max, persistent) are offered. Its ACP option has id `effort` and category `thought_level`; the model option has id `model` and category `model`. The current effort is T3's default, else the middle allowed value.
- The model discovery answer uses `discoveryConfigOptions`: its effort option is `effortUnion(catalog)`, every effort any entry has, by the worker's names, because the worker copies that one list to every model. Linear's per-model effort list is therefore approximate.
- `session/set_config_option` answers with the full `configOptions`, from `configOptions(catalog, selection)`, with the selected model's own efforts.
