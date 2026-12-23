(async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const act = async (tab, action) => {
    try {
      await browser.filePaste.act(tab.id, action);
    } catch (error) {
      throw Error(action.split(":").slice(0, 2).join(":") + " failed: " + error.message);
    }
  };
  async function attachmentBytes(list) {
    const result = [];
    for (const item of list) {
      const file = await browser.compose.getAttachmentFile(item.id);
      result.push([item.name, ...new Uint8Array(await file.arrayBuffer())]);
    }
    return result;
  }
  const { os } = await browser.runtime.getPlatformInfo();
  const mac = os === "mac";
  await wait(mac ? 6500 : 3000);
  const [main] = await browser.tabs.query({ type: "mail" });
  try {
    const eml = [
      "From: a@example.invalid",
      "To: b@example.invalid",
      "Subject: Test",
      "MIME-Version: 1.0",
      "Content-Type: multipart/mixed; boundary=bbb",
      "",
      "--bbb",
      "Content-Type: text/plain",
      "",
      "hello",
      ...["first file.txt", "two.bin"].flatMap((name, i) => [
        "--bbb",
        "Content-Type: application/octet-stream",
        'Content-Disposition: attachment; filename="' + name + '"',
        "Content-Transfer-Encoding: base64",
        "",
        i ? "AP8B" : "YWJj",
      ]),
      "--bbb--",
      "",
    ].join("\r\n");
    if (!stock) {
      // The reading pane has different focus and tab handling from an EML tab.
      // Use the same profile for successive copies so stale files are detectable.
      for (const box of ["Inbox", "Sent", "Compose"]) {
        let src = main;
        if (box === "Compose") {
          src = await browser.compose.beginNew({ subject: "Source" });
          await act(src, "pc2");
          for (let i = 0; i < 100; i++) {
            if ((await browser.compose.listAttachments(src.id)).length === 2) break;
            await wait(100);
          }
          if ((await browser.compose.listAttachments(src.id)).length !== 2)
            throw Error("Source email did not receive both files");
        } else {
          const message = eml.replace("Subject: Test", "Subject: " + box)
            .replace("a@example.invalid", box === "Sent" ? "test@example.invalid" : "other@example.invalid")
            .replace("b@example.invalid", box === "Sent" ? "other@example.invalid" : "test@example.invalid")
            .replace("MIME-Version:", "Message-ID: <" + box + "@example.invalid>\r\nMIME-Version:");
          await act(src, "folder:" + box + ":" + btoa(message));
        }
        for (const count of [1, 2]) {
          await act(src, "pickFiles" + count);
          await wait(mac ? 1500 : 850);
          const dst = await browser.compose.beginNew({ subject: "Destination" });
          await wait(500);
          for (const method of ["email", "pasteMenu"]) {
            await act(dst, method === "email" ? "email" + count : method);
            await wait(mac ? 2200 : 1400);
            const list = await browser.compose.listAttachments(dst.id);
            const result = await attachmentBytes(list);
            await act(main, "result " + box + method + count + " " + JSON.stringify(result));
            if (box === "Inbox" && count === 1 && method === "pasteMenu")
              await act(dst, "editTemporaryCopy");
            for (const item of list) await browser.compose.removeAttachment(dst.id, item.id);
          }
          await browser.tabs.remove(dst.id);
          await wait(400);
          if (box === "Inbox" && count === 1) {
            // Copy the same selection again without leaving the source message.
            await act(src, "menuCopy");
            await wait(mac ? 1500 : 850);
            const retry = await browser.compose.beginNew({ subject: "Fresh copy" });
            await wait(500);
            await act(retry, "pasteMenu");
            await wait(mac ? 2200 : 1400);
            const result = await attachmentBytes(await browser.compose.listAttachments(retry.id));
            await act(main, "result InboxRecopy1 " + JSON.stringify(result));
            await browser.tabs.remove(retry.id);
            await wait(400);
          }
        }
        if (src !== main) await browser.tabs.remove(src.id);
      }
    }
    for (const count of [1, 2]) {
      const src = await browser.messageDisplay.open({
        file: new File([eml], "test.eml", { type: "message/rfc822" }),
        location: "tab",
      });
      await wait(1000);
      if (os === "linux" && count === 1) {
        for (const command of ["menuAll", "menuSelected"]) {
          await act(src, command);
          await wait(800);
        }
      }
      await act(src, "copy" + count);
      await wait(2100);
      if (mac) await act(src, "finder" + count);
      const dst = await browser.compose.beginNew({ subject: "Test" });
      await wait(900);
      for (const op of ["email", "pc"]) {
        await act(dst, op + count);
        await wait(mac ? 9000 : 3500);
        const list = await browser.compose.listAttachments(dst.id);
        const result = await attachmentBytes(list);
        await act(main, "result " + op + count + " " + JSON.stringify(result));
        if (os === "linux" && count === 1 && op === "pc") {
          await act(dst, "menuCompose");
          await wait(800);
        }
        for (const item of list) await browser.compose.removeAttachment(dst.id, item.id);
        if (op === "email" && os === "linux") {
          await act(dst, "text" + count);
          await wait(1500);
          const details = await browser.compose.getComposeDetails(dst.id);
          const files = await browser.compose.listAttachments(dst.id);
          await act(
            main,
            "textResult" +
              count +
              " " +
              JSON.stringify([details.plainTextBody.trim(), files.length]),
          );
        }
      }
      await browser.tabs.remove(dst.id);
      await wait(500);
      await act(src, "drag" + count);
      if (!mac) await wait(4500);
      await browser.tabs.remove(src.id);
    }
    // Pause a real attachment fetch until after the paste keystroke. A fresh
    // source tab prevents drag preparation or a previous copy warming the cache.
    if (!stock) {
      for (const method of ["key", "menu"]) {
        for (const cancel of [false, true]) {
          const src = await browser.messageDisplay.open({
            file: new File([eml], "slow.eml", { type: "message/rfc822" }),
            location: "tab",
          });
          await wait(1000);
          await act(src, "hold");
          await act(src, method === "menu" ? "menuSlow" : "slowKey");
          await act(src, "waitFetch");
          const dst = await browser.compose.beginNew({ subject: "Delayed copy" });
          await wait(900);
          await act(dst, "slowPaste");
          await act(dst, "waitPaste");
          if ((await browser.compose.listAttachments(dst.id)).length)
            throw Error("Pasted a stale file while the download was paused");
          if (cancel) await act(main, "replaceClipboard");
          await act(src, "release");
          await wait(1200);
          const files = await browser.compose.listAttachments(dst.id);
          const names = files.map((item) => item.name);
          if (cancel ? names.length : names.length !== 1 || names[0] !== "first file.txt")
            throw Error("Unexpected paste after " + method + " copy: " + JSON.stringify(names));
          if (!cancel) {
            const file = await browser.compose.getAttachmentFile(files[0].id);
            if ((await file.text()) !== "abc") throw Error("Wrong attachment content");
          }
          await act(main, "timing " + method + (cancel ? "Cancel" : "Paste"));
          await browser.tabs.remove(dst.id);
          await browser.tabs.remove(src.id);
        }
      }
    }
    await act(main, "done");
  } catch (e) {
    await act(main, "error " + e.message + " " + e.stack);
  }
})();
