import { testRender } from "@opentui/react/test-utils";
import { expect, test } from "bun:test";
import { Clickable } from "../../src/components/Clickable";
import { QueueList } from "../../src/components/QueueList";

test("a click that moves one cell still clicks; a longer drag, or a release on another button, does not", async () => {
  const got: string[] = [];
  const on = (name: string) => () => void got.push(name);
  const r = await testRender(
    <QueueList
      items={["hello"]}
      width={80}
      onSendNow={on("send")}
      onSteer={on("steer")}
      onEdit={on("edit")}
      onDelete={on("delete")}
    />,
    { width: 80, height: 4 },
  );
  await r.renderOnce();
  const x = r.captureCharFrame().split("\n")[0]!.indexOf("Send now");
  const press = async (from: number, to: number) => {
    await r.mockMouse.drag(from, 0, to, 0);
    return got.splice(0);
  };
  await r.mockMouse.click(x, 0);
  expect(got.splice(0)).toEqual(["send"]);
  expect(await press(x + 2, x + 3)).toEqual(["send"]);
  expect(await press(x + 3, x + 2)).toEqual(["send"]);
  expect(await press(x, x + 5)).toEqual([]);
  expect(await press(x + 8, x + 9)).toEqual([]); // from Send now onto Edit
  r.renderer.destroy();
});

test("dragging over a row selects its text and does not click it", async () => {
  let clicks = 0;
  const r = await testRender(
    <Clickable onClick={() => void clicks++}>
      <text>Read src/app.tsx</text>
    </Clickable>,
    { width: 40, height: 3 },
  );
  await r.renderOnce();
  await r.mockMouse.drag(0, 0, 3, 0);
  expect(clicks).toBe(0);
  expect(r.renderer.getSelection()?.getSelectedText()).toBe("Read");
  r.renderer.destroy();
});
