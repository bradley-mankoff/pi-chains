# Vendored anti-slop rules

Upstream: https://github.com/dmmulroy/anti-slop
Commit: `63dbb09f73438e550a6991dc6d778f979ffbf183` (2026-11-20, "docs: recommend cloudflare/oxlint-config over anti-slop")
Licence: MIT (Copyright (c) 2026 Dillon Mulroy). Full text in `LICENSE.anti-slop`.
The `vendor/eslint-stylistic/` files stay under their own MIT licence; see
`vendor/eslint-stylistic/LICENSE` and `vendor/eslint-stylistic/UPSTREAM.md`.

Only the rules that `@cloudflare/oxlint-config` 0.2.0 does not already cover
are vendored here. The rest are skipped because the Cloudflare preset turns on
an equivalent `quality/` rule. Effect rules are not vendored: this repo does
not use Effect.

## Vendored (6)

These are wired into `oxlint.config.ts` as `anti-slop/*` errors via
`lint/anti-slop/index.ts`:

- `no-module-mocking` — rejects Vitest/Jest `mock`, `doMock`, and
  `unstable_mockModule` calls in favour of real dependency seams.
- `no-runtime-typeof` — requires boundary parsing instead of ad hoc `typeof`
  narrowing. Existence probes against `"undefined"` stay allowed.
- `no-shape-in-symbol-names` — rejects the case-insensitive substring `shape`
  in locally owned symbol names; static member names such as Zod's
  `schema.shape` stay allowed.
- `no-unknown-parameters` — rejects `unknown` on function inputs except the
  explicit `cause` convention and the exact subject of a type predicate.
- `require-readable-spacing` — inserts blank lines between top-level
  declarations, around multiline bindings, before control flow/returns, and
  after blocks; compact single-line binding groups, imports, and overload
  signatures stay grouped. Autofix with `oxlint --fix`, then the formatter.
- `require-safety-comment-for-type-assertion` — requires each non-`const`
  assertion to carry a nearby `SAFETY:` justification.

Supporting files copied for these rules: `shared/function-parameters.ts`
(used by `no-unknown-parameters`), `shared/scope.ts` (used by
`no-module-mocking`), and `vendor/eslint-stylistic/*` (used by
`require-readable-spacing`).

## Skipped: already in the Cloudflare preset (12)

Each anti-slop rule below is covered by the preset rule beside it. The
preset's `quality/` rules are the upstreamed versions of the same checks.

- `no-array-filter-map` — covered by `quality/no-array-filter-map`
- `no-chained-type-assertions` — covered by `quality/no-chained-type-assertions`
- `no-conditional-empty-object-spread` — covered by `quality/no-conditional-empty-object-spread`
- `no-known-value-widening` — covered by `quality/no-known-value-widening`
- `no-object-parameters` — covered by `quality/no-object-parameters`
- `no-reduce-accumulator-copy` — covered by `quality/no-reduce-accumulator-copy`
  (alongside native `oxc/no-accumulating-spread`, which the preset also enables)
- `no-reflect-apply` — covered by `quality/no-reflect-apply`
- `no-reflect-get` — covered by `quality/no-reflect-get`
- `no-unknown-returns` — covered by `quality/no-unknown-returns`
- `no-unknown-type-aliases` — covered by `quality/no-unknown-type-aliases`
- `no-unsafe-dictionary-type` — covered by `quality/no-unsafe-dictionary-type`
- `no-widen-then-assert` — covered by `quality/no-widen-then-assert`

## Updating

This directory is owned by us now, not a package. To pick up an upstream fix,
copy the changed rule (and any shared/vendor file it needs) from the upstream
commit, read it, and keep this README's commit line and lists accurate.
Do not run the upstream installer skill; it copies and rewrites files on its
own.
