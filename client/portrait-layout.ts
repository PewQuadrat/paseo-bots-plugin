import type { Bot } from "../shared/bots";

type PortraitGeometry = {
  body: { width: number; height: number; top: number; radius: number; bottomRadius?: number; rotation?: string };
  eyes: { x: number; top: number; width: number; height: number; rightWidth?: number };
};

const portraitGeometry: Record<Bot["portrait"], PortraitGeometry> = {
  bean: { body: { width: .82, height: .76, top: .12, radius: .39, rotation: "-9deg" },
    eyes: { x: .42, top: .34, width: .085, height: .225 } },
  square: { body: { width: .76, height: .76, top: .12, radius: .235, rotation: "6deg" },
    eyes: { x: .54, top: .39, width: .13, height: .21 } },
  cushion: { body: { width: .8, height: .78, top: .11, radius: .26 },
    eyes: { x: .43, top: .32, width: .095, height: .22 } },
  bun: { body: { width: .86, height: .69, top: .16, radius: .39, bottomRadius: .21 },
    eyes: { x: .59, top: .39, width: .205, height: .09 } },
  diamond: { body: { width: .62, height: .62, top: .19, radius: .185, rotation: "43deg" },
    eyes: { x: .5, top: .47, width: .09, height: .15 } },
  arch: { body: { width: .68, height: .77, top: .09, radius: .33, bottomRadius: .165 },
    eyes: { x: .51, top: .47, width: .075, height: .19 } },
  riverStone: { body: { width: .8, height: .73, top: .14, radius: .36, rotation: "-10deg" },
    eyes: { x: .44, top: .31, width: .072, rightWidth: .13, height: .25 } },
  pudding: { body: { width: .84, height: .71, top: .16, radius: .24, bottomRadius: .36 },
    eyes: { x: .47, top: .46, width: .19, rightWidth: .23, height: .12 } },
};

export function portraitLayout(portrait: Bot["portrait"], size: number) {
  const { body, eyes } = portraitGeometry[portrait];
  const leftWidth = Math.max(2, size * eyes.width);
  const rightWidth = Math.max(2, size * (eyes.rightWidth ?? eyes.width));
  const gap = size * .09;
  const x = size * eyes.x - (leftWidth + gap + rightWidth) / 2;
  return {
    body, gap, top: size * eyes.top, height: Math.max(2, size * eyes.height),
    left: { x, width: leftWidth },
    right: { x: x + leftWidth + gap, width: rightWidth },
  };
}
