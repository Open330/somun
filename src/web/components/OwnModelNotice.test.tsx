import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { OWN_WRITER_CALLS } from "@core/own-writer";
import { OwnModelNotice } from "./OwnModelNotice";

it("says whose model and usage it is, with the limit the server keeps", () => {
  const key = renderToStaticMarkup(<OwnModelNotice provider="anthropic" />);
  expect(key).toContain("본인 Claude 모델");
  expect(key).toContain(`최대 ${OWN_WRITER_CALLS.server}번`);
  expect(key).toContain("본인 Anthropic 계정");
  const local = renderToStaticMarkup(<OwnModelNotice provider="local-agent" />);
  expect(local).toContain(`최대 ${OWN_WRITER_CALLS.local}번`);
  expect(local).toContain("본인 Claude 계정");
});

it("keeps one line on the drafting screens and the details one click away", () => {
  const html = renderToStaticMarkup(<OwnModelNotice compact provider="anthropic" />);
  expect(html).toMatch(/^<details[^>]*><summary>본인 Claude로 쓰고, 사용량도 본인 몫입니다.<\/summary>/);
  expect(html).toContain(`최대 ${OWN_WRITER_CALLS.server}번`);
});
