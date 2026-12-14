// import Mellowtel from "mellowtel";
// (async () => {
//    const mellowtel = new Mellowtel("f4b8d4f8");
//    await mellowtel.initBackground(true);
//    await mellowtel.generateAndOpenOptInLink();
//    console.log(
//       mellowtel.generateSettingsLink,
//       mellowtel.generateUpdateLink,
//       mellowtel.openUserSettingsInPopupWindow
//    );
// })();

// Set default settings on install
chrome.runtime.onInstalled.addListener(() => {
   chrome.storage.sync.set({ enableDrag: true, enableShiftClick: true });
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
   const { action, value } = request;
   if (action == "add") updateUnblockRulesAdd([value]).then(sendResponse);
   if (action == "remove") updateUnblockRulesRemove([value]);
   return true; // its important to keep open the message channel
});

function addFramerRule(keyword) {
   chrome.declarativeNetRequest.updateSessionRules(
      { addRules: [generateUnblockRule(keyword)] },
      () => {
         if (chrome.runtime.lastError) {
            console.log(chrome.runtime.lastError.message);
         }
      }
   );
}

function stringToId(str) {
   let id = str.length;
   Array.from(str).forEach((it) => {
      id += it.charCodeAt();
   });
   return id * 10000 + 6794;
}

function generateUnblockRule(keyword) {
   return {
      id: stringToId(keyword),
      priority: 1,
      action: {
         type: "modifyHeaders",
         responseHeaders: [
            { header: "x-frame-options", operation: "remove" },
            { header: "content-security-policy", operation: "remove" },
         ],
      },
      condition: { urlFilter: `*${keyword}*`, resourceTypes: ["main_frame", "sub_frame"] },
   };
}

async function updateUnblockRulesAdd(keywords) {
   let sessionRulesAll = await chrome.declarativeNetRequest.getSessionRules();
   let sessionRulesFramer = sessionRulesAll.filter((rule) => isFramerID(rule["id"]));
   let sessionKeywords = sessionRulesFramer.map((rule) =>
      rule["condition"]["urlFilter"].replaceAll("*", "")
   );
   let sessionKeywordsToAdd = keywords.filter((keyword) => sessionKeywords.indexOf(keyword) == -1);
   sessionKeywordsToAdd.forEach((it) => addFramerRule(it));
   return true;
}

async function updateUnblockRulesRemove(keywords) {
   let sessionRulesAll = await chrome.declarativeNetRequest.getSessionRules();
   let sessionRulesFramer = sessionRulesAll.filter((rule) => isFramerID(rule["id"]));
   let sessionRulesToRemove = sessionRulesFramer.filter(
      (rule) => keywords.indexOf(rule["condition"]["urlFilter"].replaceAll("*", "")) == -1
   );

   let sessionRulesToRemoveIDs = sessionRulesToRemove.map((rule) => rule["id"]);

   await chrome.declarativeNetRequest.updateSessionRules(
      { removeRuleIds: sessionRulesToRemoveIDs },
      () => {
         if (chrome.runtime.lastError) {
            console.log(chrome.runtime.lastError.message);
         }
      }
   );
}

function isFramerID(id) {
   let idString = String(id);
   if (idString.length > 4 && idString.substring(idString.length - 4, idString.length) == 6794) {
      return true;
   }
   return false;
}
