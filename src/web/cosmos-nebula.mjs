import { renderNebula } from "/cosmos/renderers/nebula.js";

const nebula = renderNebula(9000, 640).transferToImageBitmap();
postMessage(nebula, [nebula]);
