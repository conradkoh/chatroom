---
type: best-practice
title: Project stability pyramid
description: Four ordered layers that stabilise a change. Solidify each layer before you start the next.
tags: [quality, refactoring, testing, review]
status: stable
---

# Project Stability Pyramid

The Project Stability Pyramid orders the work that turns a working change into a stable one. Each layer supports the next, so a change in a lower layer invalidates the work above it. Work from the bottom up.

## 1. Folder and file structure

Put each file where its relative path shows its architecture layer. Follow the repository conventions for folders, file names, and module boundaries. A reader must reach the module from the folder path alone, without opening another index.

**Ready when:** every new or changed file sits in the folder its architecture layer owns, and no file exists only to forward another file.

## 2. Type system

Model the domain entities with named types. Reduce casts, unconstrained `any` or `unknown`, and optional fields. Make impossible states fail to compile. Apply the SOLID object design principles where they fit: one reason to change a module, extension without editing callers, and narrow interfaces at the boundary.

**Ready when:** every domain entity has one named type, every boundary type is derived from its schema, and each remaining cast has a written reason.

## 3. Runtime assertions

Validate every external input at its boundary: requests, environment values, files, and responses from another service. Use a schema, such as Zod, and derive the TypeScript type from it, so the runtime check and the static type cannot disagree. Do not validate internal values that the type system already proves.

**Ready when:** each boundary parses its input once, the parsed value is the only value the inner code sees, and a failed parse gives one clear message.

## 4. Unit tests

Cover the meaningful combinations and the edge cases, not every line. Observe each result at a public interface: a function's return value, a rendered string, a written row, or a CLI command's output. Make each expected value easy to check: use a literal, a worked example, or the specification, never a recomputation of the code's own formula.

**Ready when:** the tests fail when the behaviour breaks, they pass when it is correct, and a reader can see the expected result without running the code.
