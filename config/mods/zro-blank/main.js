import { View, div } from "gpui-kit";
import { theme } from "herdr";

export default class Blank extends View {
  render() {
    return div().size_full().bg(theme().background);
  }
}
