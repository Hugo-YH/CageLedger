// Adapted from staged-components 1.1.3 (c) 2019 awmleer. See LICENSE.
const { createElement } = require("react");

function renderNext(next) {
  // Give each nested stage its own React component and hook state.
  return typeof next === "function" ? createElement(RenderStage, { render: next }) : next;
}

function RenderStage({ render }) {
  return renderNext(render());
}

exports.staged = function staged(render) {
  return function Staged(props, ref) {
    return renderNext(render(props, ref));
  };
};
