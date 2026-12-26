import { useState } from "react";
import { Controls, useSettings } from "./Type";
import { Specimen } from "./Specimen";
export default function FontPreview({ id }: { id: number }) {
  const { settings, patch, deferred } = useSettings();
  const [current, change] = useState(id);
  return (
    <div className="font-ui type-preview">
      <Controls s={settings} patch={patch} />
      {current !== id && (
        <button onClick={() => change(id)}>Return to selected asset</button>
      )}
      <Specimen key={current} id={current} s={deferred} change={change} />
    </div>
  );
}
