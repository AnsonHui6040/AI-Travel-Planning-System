import { describe, expect, it, vi } from "vitest";
import { makeScrub, resolveKnownValues } from "./scrub-core";

// S-07：交給 AI 的文字先移除已知的全名、電話、電子郵件。注入的提供者失敗時 fail closed；App 的行為不變

const TRIP = "aaaaaaaa-0000-4000-8000-000000000000";

describe("makeScrub", () => {
  it("移除已知的全名、電話與電子郵件，其餘文字不變", () => {
    const scrub = makeScrub(["陳美華", "+886 912-345-678", "mei@example.test"]);
    const text = scrub("陳美華說 +886 912-345-678 或 mei@example.test 都可以，記得帶護照");
    expect(text).not.toContain("陳美華");
    expect(text).not.toContain("912-345-678");
    expect(text).not.toContain("mei@example.test");
    expect(text).toContain("記得帶護照");
  });

  it("沒有已知值時仍以規則移除電子郵件與電話", () => {
    const text = makeScrub([])("聯絡 someone@example.test");
    expect(text).not.toContain("someone@example.test");
  });

  it("空字串原樣回傳", () => {
    expect(makeScrub(["陳美華"])("")).toBe("");
  });
});

describe("resolveKnownValues", () => {
  it("有注入提供者時只用提供者，不呼叫 session 的讀取", async () => {
    const injected = vi.fn(async () => ["陳美華"]);
    const fromSession = vi.fn(async () => ["不該被用到"]);
    await expect(resolveKnownValues(injected, fromSession, TRIP)).resolves.toEqual(["陳美華"]);
    expect(injected).toHaveBeenCalledWith(TRIP);
    expect(fromSession).not.toHaveBeenCalled();
  });

  it("注入的提供者失敗時丟出例外，不退回空陣列（fail closed）", async () => {
    const injected = vi.fn(async () => {
      throw new Error("rpc 失敗");
    });
    const fromSession = vi.fn(async () => []);
    await expect(resolveKnownValues(injected, fromSession, TRIP)).rejects.toThrow("rpc 失敗");
    expect(fromSession).not.toHaveBeenCalled();
  });

  it("沒有提供者（App）時取 session 的值", async () => {
    await expect(resolveKnownValues(undefined, async () => ["王小明"], TRIP)).resolves.toEqual(["王小明"]);
  });

  it("沒有提供者（App）時 session 讀取失敗仍略過，維持既有行為", async () => {
    await expect(
      resolveKnownValues(
        undefined,
        async () => {
          throw new Error("x");
        },
        TRIP,
      ),
    ).resolves.toEqual([]);
  });
});
