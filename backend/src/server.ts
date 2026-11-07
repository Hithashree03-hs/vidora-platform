
import "dotenv/config";
import app from "./app.js";
import { startSubscriptionScheduler } from "./services/subscription.scheduler.js";

const PORT = Number(process.env.PORT) || 5000;

app.listen(PORT, () => {
  console.log(`Vidora API running at http://localhost:${PORT}`);
  startSubscriptionScheduler();
});
