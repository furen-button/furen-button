const {onValueWritten} = require("firebase-functions/v2/database");
const {initializeApp} = require("firebase-admin/app");
const {getDatabase} = require("firebase-admin/database");
// const logger = require("firebase-functions/logger");
initializeApp();

exports.updateCount = onValueWritten(
    {
      ref: "claps/{uid}/{targetId}/count",
      instance: "furen-button-default-rtdb",
      region: "asia-southeast1",
    },
    async (event) => {
      const targetId = event.params.targetId;
      const MAX_UP_VALUE = 10000;
      const countUp = async (upValue) => {
        // 同時に再生されても数え漏れないように、読み書きをまとめて行う
        await getDatabase().ref(`counts/${targetId}/count`)
            .transaction((nowValue) => (nowValue ?? 0) + upValue);
      };
      const afterValue = event.data.after.val();
      if (MAX_UP_VALUE < afterValue) {
        /* empty */
      } else if (event.data.before.exists()) {
        const beforeValue = event.data.before.val();
        if (beforeValue === afterValue) {
          return;
        }
        const diff = afterValue - beforeValue;
        await countUp(Math.max(1, diff));
      } else {
        await countUp(Math.max(1, afterValue));
      }
    },
);
