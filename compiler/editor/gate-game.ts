import { mountGateYard, reportFailure } from "./gate-yard.ts";

mountGateYard(true).then(() => {
  document.querySelector<HTMLFieldSetElement>("#actions")!.disabled = false;
}).catch(reportFailure);
