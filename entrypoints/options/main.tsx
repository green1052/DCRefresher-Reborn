import { render } from "preact";

import "@/assets/styles/pages.css";

import {followSystemAppearance} from "@/utils/dom";

import {App} from "./App";

followSystemAppearance();

render(<App/>, document.getElementById("root")!);
