import { View } from "gpui-kit";
import { props } from "herdr";
import Board from "./board.js";
import Sidebar from "./sidebar.js";
import Editor from "./editor.js";

// Herdr creates one copy per layout block or overlay. Each copy delegates to
// the view requested by its props while sharing this mod's components and data.
export default class Projects extends View {
  init(_props, cx) {
    const input = props();
    const Mode = input?.view === "sidebar" ? Sidebar
      : input?.view === "editor" ? Editor : Board;
    this.panel = Object.create(Mode.prototype);
    this.panel.init(input, cx);
  }

  render() {
    return this.panel.render();
  }
}
