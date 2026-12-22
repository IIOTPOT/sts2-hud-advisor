// OCR tests: synthetic card texts instead of the local texts of this Mac (data/local/).
// Require it before the modules of src/.
const path = require("node:path");
process.env.STS2_LOCAL_DATA_DIR = path.join(__dirname, "..", "fixtures", "local-data");
