import React, {
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  Animated,
  AppState,
  Easing,
  Platform,
  StyleSheet,
  View,
} from "react-native";
import Svg, {
  Circle,
  Defs,
  Ellipse,
  G,
  LinearGradient,
  Path,
  RadialGradient,
  Stop,
} from "react-native-svg";

export type TwinState =
  | "IDLE"
  | "CURIOUS"
  | "LISTENING"
  | "THINKING"
  | "CONFIDENT"
  | "UNCERTAIN"
  | "HAPPY"
  | "CONCERNED"
  | "SURPRISED"
  | "LEARNING";

export type TwinProps = {
  size?: number;
  state?: TwinState;
  reducedMotion?: boolean;
  /** Knowledge coverage: accepts a fraction or a percentage; never implies accuracy. */
  level?: number;
};

type Temperament = {
  duration: number;
  breath: number;
  sway: number;
  openness: number;
  tilt: number;
  brightness: number;
};

const moods: Record<TwinState, Temperament> = {
  IDLE: {
    duration: 4700,
    breath: 0.026,
    sway: 2.0,
    openness: 1.0,
    tilt: 0.0,
    brightness: 0.82,
  },
  CURIOUS: {
    duration: 3400,
    breath: 0.04,
    sway: 3.8,
    openness: 1.11,
    tilt: 0.1,
    brightness: 0.89,
  },
  LISTENING: {
    duration: 2400,
    breath: 0.048,
    sway: 1.4,
    openness: 1.08,
    tilt: 0.03,
    brightness: 0.94,
  },
  THINKING: {
    duration: 2200,
    breath: 0.021,
    sway: 5.2,
    openness: 0.88,
    tilt: 0.14,
    brightness: 0.81,
  },
  CONFIDENT: {
    duration: 5000,
    breath: 0.02,
    sway: 1.0,
    openness: 1.07,
    tilt: 0.0,
    brightness: 1.0,
  },
  UNCERTAIN: {
    duration: 3600,
    breath: 0.018,
    sway: 3.0,
    openness: 0.87,
    tilt: -0.12,
    brightness: 0.64,
  },
  HAPPY: {
    duration: 2700,
    breath: 0.054,
    sway: 3.1,
    openness: 1.15,
    tilt: 0.06,
    brightness: 1.0,
  },
  CONCERNED: {
    duration: 5300,
    breath: 0.014,
    sway: 1.6,
    openness: 0.82,
    tilt: -0.08,
    brightness: 0.7,
  },
  SURPRISED: {
    duration: 1800,
    breath: 0.062,
    sway: 4.0,
    openness: 1.21,
    tilt: 0.13,
    brightness: 1.0,
  },
  LEARNING: {
    duration: 3000,
    breath: 0.038,
    sway: 4.6,
    openness: 1.03,
    tilt: -0.04,
    brightness: 0.95,
  },
};

type Point3 = { x: number; y: number; z: number };
type Strand = { d: string; opacity: number; width: number; depth: number };
const TAU = Math.PI * 2;

function normalize(p: Point3): Point3 {
  const length = Math.hypot(p.x, p.y, p.z) || 1;
  return { x: p.x / length, y: p.y / length, z: p.z / length };
}

function cross(a: Point3, b: Point3): Point3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

/** A continuous silk ribbon winds around a trefoil in three dimensions.
 * Geometry changes only with state/coverage; native transforms animate the result.
 */
function createStrands(
  openness: number,
  tilt: number,
  coverage: number,
): Strand[] {
  const strands: Strand[] = [];
  const count = 62 + Math.round(coverage * 22);
  const steps = 216;
  const rotateX = 0.83 + tilt;
  const rotateY = -0.39;
  const rotateZ = -0.29 + tilt * 0.3;

  for (let strand = 0; strand < count; strand++) {
    const ribbonAngle = (strand / count) * TAU;
    let d = "";
    let depth = 0;
    for (let point = 0; point <= steps; point++) {
      const t = (point / steps) * TAU;
      const radial = 1.62 + Math.cos(3 * t) * 0.58 * openness;
      const center = {
        x: radial * Math.cos(2 * t),
        y: radial * Math.sin(2 * t),
        z: Math.sin(3 * t) * 0.84 * openness,
      };
      const tangent = normalize({
        x:
          -1.74 * openness * Math.sin(3 * t) * Math.cos(2 * t) -
          2 * radial * Math.sin(2 * t),
        y:
          -1.74 * openness * Math.sin(3 * t) * Math.sin(2 * t) +
          2 * radial * Math.cos(2 * t),
        z: 2.52 * openness * Math.cos(3 * t),
      });
      const normal = normalize(cross(tangent, { x: 0, y: 0, z: 1 }));
      const binormal = normalize(cross(tangent, normal));
      const twist = ribbonAngle + t * 2;
      const ribbonWidth = 0.35 + Math.sin(t * 3 + 0.8) * 0.08;
      const alongNormal = Math.cos(twist) * ribbonWidth;
      const alongBinormal = Math.sin(twist) * ribbonWidth * 0.6;
      const x = center.x + normal.x * alongNormal + binormal.x * alongBinormal;
      const y = center.y + normal.y * alongNormal + binormal.y * alongBinormal;
      const z = center.z + normal.z * alongNormal + binormal.z * alongBinormal;

      const y1 = y * Math.cos(rotateX) - z * Math.sin(rotateX);
      const z1 = y * Math.sin(rotateX) + z * Math.cos(rotateX);
      const x2 = x * Math.cos(rotateY) + z1 * Math.sin(rotateY);
      const z2 = -x * Math.sin(rotateY) + z1 * Math.cos(rotateY);
      const x3 = x2 * Math.cos(rotateZ) - y1 * Math.sin(rotateZ);
      const y3 = x2 * Math.sin(rotateZ) + y1 * Math.cos(rotateZ);
      const perspective = 7.6 / (7.6 - z2);
      const screenX = 200 + x3 * 58 * perspective;
      const screenY = 193 + y3 * 64 * perspective;
      d += `${point ? "L" : "M"}${screenX.toFixed(2)},${screenY.toFixed(2)} `;
      depth += z2;
    }
    strands.push({
      d,
      depth: depth / steps,
      opacity: 0.23 + (Math.cos(ribbonAngle - 0.7) + 1) * 0.21,
      width: strand % 9 === 0 ? 1.0 : 0.55,
    });
  }
  return strands.sort((a, b) => a.depth - b.depth);
}

const Twin = memo(function Twin({
  size = 320,
  state = "IDLE",
  reducedMotion = false,
  level = 0.35,
}: TwinProps) {
  const animation = useRef(new Animated.Value(0)).current;
  const [systemReducedMotion, setSystemReducedMotion] = useState(true);
  const [active, setActive] = useState(AppState.currentState !== "background");
  const mood = moods[state] ?? moods.IDLE;
  const rawCoverage = level > 1 ? level / 100 : level;
  const coverage = Number.isFinite(rawCoverage)
    ? Math.min(1, Math.max(0, rawCoverage))
    : 0;
  const strands = useMemo(
    () => createStrands(mood.openness, mood.tilt, coverage),
    [mood.openness, mood.tilt, coverage],
  );
  const id = `twin${useId().replace(/[^a-zA-Z0-9]/g, "")}`;

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (mounted) setSystemReducedMotion(enabled);
      })
      .catch(() => {
        /* A failed preference read keeps motion disabled. */
      });
    const motionListener = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setSystemReducedMotion,
    );
    const stateListener = AppState.addEventListener("change", (value) =>
      setActive(value === "active"),
    );
    return () => {
      mounted = false;
      motionListener.remove();
      stateListener.remove();
    };
  }, []);

  useEffect(() => {
    animation.stopAnimation();
    animation.setValue(0);
    if (reducedMotion || systemReducedMotion || !active) return;
    const motion = Animated.loop(
      Animated.sequence([
        Animated.timing(animation, {
          toValue: 1,
          duration: mood.duration,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: Platform.OS !== "web",
          isInteraction: false,
        }),
        Animated.timing(animation, {
          toValue: 0,
          duration: mood.duration,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: Platform.OS !== "web",
          isInteraction: false,
        }),
      ]),
    );
    motion.start();
    return () => motion.stop();
  }, [animation, active, reducedMotion, systemReducedMotion, mood.duration]);

  return (
    <View
      pointerEvents="none"
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[s.root, { width: size, height: size }]}
    >
      <Svg width={size} height={size} viewBox="0 0 400 400" style={s.ambient}>
        <Defs>
          <RadialGradient id={`${id}a`} cx="50%" cy="49%" r="50%">
            <Stop
              offset="0"
              stopColor="#A8C98F"
              stopOpacity={0.085 * mood.brightness}
            />
            <Stop offset="0.55" stopColor="#7DAD67" stopOpacity="0.035" />
            <Stop offset="1" stopColor="#7DAD67" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Ellipse cx="200" cy="201" rx="195" ry="178" fill={`url(#${id}a)`} />
      </Svg>
      <Animated.View
        style={{
          width: size,
          height: size,
          opacity: animation.interpolate({
            inputRange: [0, 1],
            outputRange: [0.88, 1],
          }),
          transform: [
            {
              scale: animation.interpolate({
                inputRange: [0, 1],
                outputRange: [1 - mood.breath / 2, 1 + mood.breath / 2],
              }),
            },
            {
              rotate: animation.interpolate({
                inputRange: [0, 1],
                outputRange: [`${-mood.sway / 2}deg`, `${mood.sway / 2}deg`],
              }),
            },
            {
              translateY: animation.interpolate({
                inputRange: [0, 1],
                outputRange: [1, -2],
              }),
            },
          ],
        }}
      >
        <Svg width={size} height={size} viewBox="0 0 400 400">
          <Defs>
            <LinearGradient id={`${id}s`} x1="9%" y1="4%" x2="87%" y2="100%">
              <Stop offset="0" stopColor="#E2F5CF" />
              <Stop offset="0.27" stopColor="#BDDDA1" />
              <Stop offset="0.52" stopColor="#84AA82" />
              <Stop offset="0.77" stopColor="#CBE6AD" />
              <Stop offset="1" stopColor="#507369" />
            </LinearGradient>
            <LinearGradient id={`${id}l`} x1="12%" y1="0%" x2="80%" y2="100%">
              <Stop offset="0" stopColor="#F2F8DA" stopOpacity="0.7" />
              <Stop offset="0.5" stopColor="#C6E2B4" stopOpacity="0.1" />
              <Stop offset="1" stopColor="#BFE6B4" stopOpacity="0.55" />
            </LinearGradient>
          </Defs>
          <G opacity={mood.brightness}>
            {strands
              .filter((_, index) => index % 7 === 0)
              .map((strand, index) => (
                <Path
                  key={`h${index}`}
                  d={strand.d}
                  fill="none"
                  stroke="#B9D9A1"
                  strokeWidth={3}
                  opacity={0.025}
                />
              ))}
            {strands.map((strand, index) => (
              <Path
                key={index}
                d={strand.d}
                fill="none"
                stroke={`url(#${index % 11 === 0 ? `${id}l` : `${id}s`})`}
                strokeWidth={strand.width}
                opacity={strand.opacity}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}
            {/* Few quiet points keep the sculpture organic without visual noise. */}
            <Circle cx="93" cy="115" r="1.25" fill="#DCEBCD" opacity="0.55" />
            <Circle cx="319" cy="164" r="1" fill="#B0CF9D" opacity="0.5" />
            <Circle cx="283" cy="293" r="0.8" fill="#CFE4BB" opacity="0.45" />
            <Circle cx="89" cy="259" r="0.65" fill="#A4C594" opacity="0.6" />
          </G>
        </Svg>
      </Animated.View>
    </View>
  );
});

export { Twin };
export default Twin;

const s = StyleSheet.create({
  root: { alignItems: "center", justifyContent: "center" },
  ambient: { position: "absolute", top: 0, left: 0 },
});
