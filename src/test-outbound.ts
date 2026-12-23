// 단위 테스트가 실수로 실제 서비스에 요청을 보내지 않게 한다. 루프백(테스트가 띄운 서버)은 그대로 된다.
import { blockOutbound } from "./infra/outbound.js";
// 코드가 오류를 삼켜도 알 수 있게 막은 주소를 적는다.
blockOutbound((host) => console.warn(`test tried to reach ${host}; mock this request`));
