import {
  Slider as SdkSlider,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
} from "@ui-sdk/react/slider";
import { cn } from "cn";

export function Slider({
  value,
  min,
  max,
  step = 1,
  label,
  onChange,
  className,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  label: string;
  onChange: (value: number) => void;
  className?: string;
}) {
  return (
    <SdkSlider
      value={value}
      min={min}
      max={max}
      step={step}
      onValueChange={(next) => {
        if (typeof next === "number") onChange(next);
      }}
      className={cn("w-full", className)}
    >
      <SliderControl className="slider-control">
        <SliderTrack className="slider-track">
          <SliderIndicator className="slider-indicator" />
          <SliderThumb aria-label={label} className="slider-thumb" />
        </SliderTrack>
      </SliderControl>
    </SdkSlider>
  );
}
