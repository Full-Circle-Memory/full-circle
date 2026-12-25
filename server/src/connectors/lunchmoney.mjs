// Lunch Money. The work is in finance/: this file only says which service.
import { financeSource } from "../finance/provider.mjs";
import lunchmoney from "../finance/providers/lunchmoney.mjs";

export default financeSource(lunchmoney, { order: 30 });
