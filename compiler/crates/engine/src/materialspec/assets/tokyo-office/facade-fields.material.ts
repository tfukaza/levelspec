import { abs, add, clamp, div, footprint, fract, gt, min, mix, mul, select, smoothstep, sub } from "@superspec/material/v1";
import type { Scalar, ScalarInput } from "@superspec/material/v1";

const seamCoverage = (distance: Scalar, span: Scalar, feather: Scalar): Scalar =>
  sub(1, smoothstep(0, 1, div(add(sub(distance, mul(span, 0.5)), feather), mul(feather, 2))));

const filteredJoint = (period: Scalar, pitch: Scalar, span: Scalar): Scalar =>
  mul(seamCoverage(mul(pitch, min(period, sub(1, period))), span,
    clamp(mul(footprint, 0.5), 0.0005, mul(pitch, 0.5))),
  div(span, add(span, mul(0.75, footprint))));

const jointCoverage = (period: Scalar, pitch: Scalar, span: Scalar): Scalar =>
  select(gt(span, 0), mix(filteredJoint(period, pitch, span), div(span, pitch),
    smoothstep(0.35, 0.85, div(footprint, pitch))), 0);

// Keep narrow joints legible in a bake while fading unresolved repetitions to their average.
export const joint = (coordinate: Scalar, pitch: Scalar, width: ScalarInput): Scalar =>
  jointCoverage(fract(div(coordinate, pitch)), pitch, min(width, mul(pitch, 0.5)));

export const dryStroke = (brush: Scalar): Scalar => smoothstep(0.05, 0.38, abs(sub(brush, 0.5)));
