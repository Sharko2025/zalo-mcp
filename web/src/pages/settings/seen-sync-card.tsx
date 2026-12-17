import { useEffect, useState } from "react";
import type { SeenSyncResponse } from "../../archive-api-types";
import { api, errorText } from "../../dashboard-api-client";
import { IconWarning } from "../../shared/dashboard-icons";
import { ErrorNote, SectionCard, ToggleKnob } from "../../shared/ui-bits";

const POLL_MS = 1_000;
const MAX_POLLS = 12;

/**
 * Cài đặt > Đồng bộ: bật thì đọc trên web sẽ báo Zalo để điện thoại hết số chưa đọc (bật mặc định); thẻ nói rõ
 * tắt thì số trên điện thoại vẫn còn. Mở thẻ là nhờ daemon hỏi
 * Zalo xem nick đang bật hay tắt "Hiển thị trạng thái Đã xem", để cảnh báo người gửi có thể thấy "Đã xem".
 */
export function SeenSyncCard({ readOnly }: { readOnly: boolean }) {
  const [state, setState] = useState<SeenSyncResponse | null>(null);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const poll = (left: number) => (r: SeenSyncResponse) => {
      if (stopped) return;
      // Chỉ lấy phần Zalo: câu trả lời tới muộn không đè nút vừa bấm
      setState((cur) => (cur ? { ...cur, zaloShowsSeen: r.zaloShowsSeen } : r));
      if (r.checking && left > 0) timer = setTimeout(() => void api.seenSync().then(poll(left - 1), fail), POLL_MS);
      else setChecking(false);
    };
    const fail = (err: unknown) => {
      if (stopped) return;
      setChecking(false);
      setError(errorText(err));
    };
    api.checkSeenSync().then(poll(MAX_POLLS), fail);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  async function toggle() {
    if (!state) return;
    setBusy(true);
    setError(null);
    try {
      const { enabled } = await api.setSeenSync(!state.enabled);
      setState((cur) => cur && { ...cur, enabled });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SectionCard title="Đồng bộ đã đọc sang điện thoại" subtitle="Đọc tin trên web thì Zalo trên điện thoại cũng hết số chưa đọc">
      {error && <ErrorNote message={error} />}
      <button
        type="button"
        role="switch"
        aria-checked={state?.enabled ?? false}
        disabled={!state || busy || readOnly}
        onClick={() => void toggle()}
        className="flex w-full items-center gap-3 py-1 text-left text-[15px] text-ink disabled:opacity-60"
      >
        <ToggleKnob on={state?.enabled ?? false} />
        {state?.enabled ? "Đang bật" : "Đang tắt"}
      </button>
      {readOnly ? (
        <p className="mt-2 text-[13px] text-ink-soft">Nick này đang Chỉ đọc nên không báo gì về Zalo.</p>
      ) : (
        state && (
          <>
            <p className="mt-2 text-[13.5px] text-ink">
              {state.enabled
                ? "Bạn đọc tin trên web thì số chưa đọc trên điện thoại tự mất. Nếu tắt, số đó vẫn còn cho tới khi bạn mở tin trên điện thoại."
                : "Bạn đọc tin trên web rồi nhưng số chưa đọc trên điện thoại VẪN CÒN, cho tới khi bạn mở tin trên điện thoại. Bật lại để số đó tự mất."}
            </p>
            <SeenStatusNote shown={state.zaloShowsSeen} checking={checking} enabled={state.enabled} />
          </>
        )
      )}
    </SectionCard>
  );
}

function SeenStatusNote({ shown, checking, enabled }: { shown: boolean | null; checking: boolean; enabled: boolean }) {
  if (checking) return <p className="mt-2 text-[13px] text-ink-soft">Đang xem cài đặt "Đã xem" trong Zalo của bạn...</p>;
  if (shown === false) {
    return <p className="mt-2 text-[13px] text-ink-soft">Zalo của bạn đang TẮT "Hiển thị trạng thái Đã xem": người gửi không thấy "Đã xem" khi bạn đọc trên web.</p>;
  }
  // Đã tắt đồng bộ thì không báo gì về Zalo, không có gì để cảnh báo
  if (!enabled) return null;
  return (
    <p className="mt-2 flex items-start gap-1.5 text-[13px] font-medium text-amber-700 dark:text-amber-400">
      <IconWarning size={15} className="mt-0.5 shrink-0" />
      <span>
        {shown ? 'Zalo của bạn đang BẬT "Hiển thị trạng thái Đã xem"' : 'Chưa biết Zalo của bạn đang bật hay tắt "Hiển thị trạng thái Đã xem"'}: người
        gửi có thể thấy "Đã xem" khi bạn đọc trên web, như khi đọc trên Zalo. Không muốn thì tắt mục đó trong Zalo trên điện thoại, phần Quyền riêng tư.
      </span>
    </p>
  );
}
