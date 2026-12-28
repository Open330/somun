import { useEffect, useState } from "react";
import { Lockup } from "../components/Mark";
import { LocaleSwitch } from "../components/LocaleSwitch";
import { t, useLocale } from "../i18n";
import { PRIVACY, PRIVACY_EFFECTIVE_DATE } from "../i18n/privacy";
import { api } from "../lib/api";

/** 개인정보 안내. 로그인하지 않아도 읽을 수 있다. */
export default function Privacy() {
  const locale = useLocale();
  const [who, setWho] = useState<{ operator: string; contact: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    api<{ operator: string; contact: string }>("/privacy").then(
      (v) => live && setWho(v),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [attempt]);
  return (
    <div className="landing privacy">
      <nav>
        <a className="brand" href="/" aria-label={t("소문 첫 화면")}>
          <Lockup size={30} />
        </a>
        <LocaleSwitch compact />
      </nav>
      <main>
        <h1>{t("개인정보 안내")}</h1>
        {PRIVACY_EFFECTIVE_DATE ? (
          <p className="muted">{t("시행일 {date}", { date: PRIVACY_EFFECTIVE_DATE })}</p>
        ) : (
          <p className="inline-notice">{t("공개 전 초안입니다. 시행일은 아직 정하지 않았습니다.")}</p>
        )}
        {PRIVACY[locale].map((s) => (
          <section key={s.id} id={s.id}>
            <h2>{s.title}</h2>
            {s.paragraphs?.map((p) => (
              <p key={p}>{p}</p>
            ))}
            {s.items && (
              <dl>
                {s.items.map(([term, detail]) => (
                  <div key={term}>
                    <dt>{term}</dt>
                    <dd>{detail}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
        ))}
        <section id="contact">
          <h2>{t("운영자와 문의처")}</h2>
          {who ? (
            <dl>
              <div>
                <dt>{t("운영자")}</dt>
                <dd>{who.operator}</dd>
              </div>
              <div>
                <dt>{t("개인정보 문의")}</dt>
                <dd>
                  <a href={`mailto:${who.contact}`}>{who.contact}</a>
                </dd>
              </div>
            </dl>
          ) : failed ? (
            <div className="inline-notice is-error" role="alert">
              <span>{t("운영자와 문의처를 불러오지 못했습니다.")}</span>
              <button
                onClick={() => {
                  setFailed(false);
                  setAttempt((n) => n + 1);
                }}
              >
                {t("다시 시도")}
              </button>
            </div>
          ) : (
            <p role="status">{t("불러오는 중…")}</p>
          )}
          <p>{t("내용이 바뀌면 이 화면에 바뀐 내용과 시행일을 적습니다.")}</p>
        </section>
      </main>
    </div>
  );
}
