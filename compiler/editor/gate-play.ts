import { mountGateYard, reportFailure } from "./gate-yard.ts";

mountGateYard(false).then(yard => {
  const play = document.querySelector<HTMLButtonElement>("#play")!;
  const yaw = document.querySelector<HTMLInputElement>("#yaw")!;
  const controls = document.querySelector<HTMLFieldSetElement>("#actions")!;
  play.disabled = yaw.disabled = false;
  yaw.oninput = () => yard.place("west", yaw.valueAsNumber);
  play.onclick = () => {
    yard.setPlaying(!yard.playing);
    play.textContent = yard.playing ? "Stop" : "Play";
    controls.disabled = !yard.playing;
    yaw.disabled = yard.playing;
  };
}).catch(reportFailure);
