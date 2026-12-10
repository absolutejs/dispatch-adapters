import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { manifest } from "../src/manifest";

describe("manifest schemas", () => {
  test("settings are a typebox 1.x object schema", () => {
    expect(Type.IsObject(manifest.settings)).toBe(true);
  });

  test("every implementation's settings are a typebox 1.x object schema", () => {
    for (const implementation of manifest.implements ?? []) {
      expect({
        contract: implementation.contract,
        isObject: Type.IsObject(implementation.settings),
      }).toEqual({ contract: implementation.contract, isObject: true });
    }
  });

  test("every tool input is a typebox 1.x object or union schema", () => {
    for (const [name, tool] of Object.entries(manifest.tools ?? {})) {
      expect({
        name,
        valid: Type.IsObject(tool.input) || Type.IsUnion(tool.input),
      }).toEqual({ name, valid: true });
    }
  });

  test("applies the implementation setting defaults", () => {
    const settings = manifest.implements?.[0]?.settings;
    if (settings === undefined)
      throw new Error("implementation settings are missing");
    expect(Value.Default(settings, {})).toEqual({
      messageStream: "outbound",
    });
  });
});
