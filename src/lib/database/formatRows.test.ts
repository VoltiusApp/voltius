// @vitest-environment jsdom
import { beforeEach, expect, test } from "vitest";
import i18n from "@/i18n";
import { approxRows } from "./formatRows";

beforeEach(() => i18n.changeLanguage("en"));

test("row estimates read compact and approximate", () => {
  expect(approxRows(840, i18n.t)).toBe("~840");
  expect(approxRows(12_400, i18n.t)).toBe("~12K");
  expect(approxRows(2_341_882, i18n.t)).toBe("~2.3M");
});

test("an unknown estimate shows no count", () => {
  expect(approxRows(null, i18n.t)).toBeNull();
});
