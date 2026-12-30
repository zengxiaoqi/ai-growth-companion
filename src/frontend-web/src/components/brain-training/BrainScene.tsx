import type { BrainIcon, BrainPosition, BrainScene as Scene } from '@/types/brain-training';

function IconTile({ item }: { item: BrainIcon }) {
  return (
    <div className="flex min-h-20 min-w-16 flex-col items-center justify-center gap-2 rounded-2xl bg-surface-container-lowest p-2">
      <span aria-hidden="true" className="text-4xl">
        {item.icon}
      </span>
      <span className="text-sm font-bold">{item.name}</span>
    </div>
  );
}

function CountGroup({ item, count }: { item: BrainIcon; count: number }) {
  return (
    <div className="flex flex-wrap justify-center gap-3" aria-label={`${item.name}图标阵列`}>
      {Array.from({ length: count }, (_, index) => (
        <IconTile key={index} item={item} />
      ))}
    </div>
  );
}

const positions: Record<BrainPosition, number> = {
  topLeft: 0,
  top: 1,
  topRight: 2,
  left: 3,
  right: 5,
  bottomLeft: 6,
  bottom: 7,
  bottomRight: 8,
};

export default function BrainScene({ scene }: { scene: Scene }) {
  switch (scene.type) {
    case 'count':
      return <CountGroup item={scene.item} count={scene.count} />;
    case 'compare':
      return (
        <div className="grid grid-cols-2 gap-3">
          {(['left', 'right'] as const).map((side) => (
            <section
              key={side}
              aria-label={side === 'left' ? '左边' : '右边'}
              className="rounded-3xl bg-secondary-container/40 p-3"
            >
              <h3 className="mb-3 text-center font-bold">{side === 'left' ? '左边' : '右边'}</h3>
              <CountGroup {...scene[side]} />
            </section>
          ))}
        </div>
      );
    case 'cards':
      return (
        <div className="flex flex-wrap justify-center gap-3">
          {scene.items.map((item, index) => (
            <IconTile key={index} item={item} />
          ))}
        </div>
      );
    case 'sequence':
      return (
        <div className="space-y-3">
          {scene.target && (
            <div className="flex items-center justify-center gap-3">
              <span className="font-bold">找一找</span>
              <IconTile item={scene.target} />
            </div>
          )}
          <div className="flex flex-wrap justify-center gap-2" aria-label="序列">
            {scene.items.map((item, index) =>
              item ? (
                <IconTile key={index} item={item} />
              ) : (
                <div
                  key={index}
                  aria-label="待补空位"
                  className="flex min-h-20 min-w-16 items-center justify-center rounded-2xl border-2 border-dashed border-primary text-4xl font-bold"
                >
                  ?
                </div>
              ),
            )}
          </div>
        </div>
      );
    case 'relative_position':
      return (
        <div
          className="mx-auto grid max-w-sm grid-cols-3 gap-2"
          aria-label="方位图（以屏幕为准）"
          dir="ltr"
        >
          {Array.from({ length: 9 }, (_, index) => (
            <div key={index} data-position-cell={index} className="min-h-24">
              {index === 4 ? (
                <IconTile item={scene.anchor} />
              ) : index === positions[scene.position] ? (
                <IconTile item={scene.item} />
              ) : null}
            </div>
          ))}
        </div>
      );
    default:
      return <p role="alert">暂时无法显示这道题，请返回后重新开始。</p>;
  }
}
