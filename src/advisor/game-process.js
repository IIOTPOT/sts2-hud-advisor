// Запущена ли игра: какой командой спросить систему и как понять ответ. Ничего не запускает сам.
//
// macOS: pgrep -x по точному имени (код выхода 1 — процесса нет). На Windows и Linux имя файла игры
// не проверено вживую, поэтому там берётся список процессов и ищется имя с пробелами или без.
// Имя процесса в Linux обрезано до 15 символов ("SlayTheSpire2.e" под Proton).

const GAME_PROCESS_NAME = "Slay the Spire 2";
const NAME_RE = /^"?(slaythespire2|slay the spire( 2|\s*$))/im;

// → { command, args, isRunning({ code, stdout }) → true / false / null (не удалось узнать) }
function gameProcessProbe(platform = process.platform) {
  if (platform === "darwin") {
    return {
      command: "pgrep",
      args: ["-x", GAME_PROCESS_NAME],
      isRunning: ({ code }) => (code === 0 ? true : code === 1 ? false : null)
    };
  }
  const isRunning = ({ code, stdout }) => (code === 0 ? NAME_RE.test(stdout || "") : null);
  if (platform === "win32") return { command: "tasklist", args: ["/NH", "/FO", "CSV"], isRunning };
  return { command: "ps", args: ["-A", "-o", "comm="], isRunning };
}

module.exports = { GAME_PROCESS_NAME, gameProcessProbe };
