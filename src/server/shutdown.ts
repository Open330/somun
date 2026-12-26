import type { Server } from "node:http";

/** 연결이 끊기기를 기다리는 시간. 그 안에 끝난 요청은 답을 받고, 계속 열려 있는 실시간 알림 연결은 끊는다. */
export const CLOSE_GRACE_MS = 3_000;

/**
 * 서버를 닫는다. close()만 부르면 화면이 열어 둔 실시간 알림(SSE) 연결이 끝날 때까지 기다리느라
 * 브라우저가 하나라도 붙어 있으면 프로세스가 끝나지 않고 결국 강제로 죽는다. 화면은 끊기면 스스로 다시 붙는다.
 */
export function closeServer(server: Server, graceMs = CLOSE_GRACE_MS): Promise<void> {
  return new Promise((done) => {
    const force = setTimeout(() => server.closeAllConnections(), graceMs);
    server.close(() => { clearTimeout(force); done(); });
  });
}
