/**
 * rescue-boarding.js: how a rescuer gets out of a vehicle and back in, seat by seat.
 *
 * Each way is a row of key frames in the space of the vehicle, for its left side; the right side is the mirror image.
 * They were fitted to the drawn doors, sills, seats and wheels (rescue-boarding.test.js measures them against the
 * triangles), so a vehicle whose cab changes needs new ones. Played backwards, the same way leads in.
 *
 *   const way = boardWay(kind, door, middle)     door 0 left front, 1 right front, 2 left rear, 3 right rear
 *   boardAt(way, body, yaw, door, t, scale, ground, P, out)   P: the 20 pose angles, out: x, y of the feet, z, heading, roll
 */
import { armTo, braceArm } from "./crew-space.js";
import { WAYS_IN } from "./rescue-boarding-in.js";

const HIP_H = 0.05, THIGH = 0.40, SHIN = 0.45; // the skeleton of crowd-life.js
const SB = 0, SR = 1, SY = 2, HP = 3, HY = 4, LR = 5, LA = 6, LE = 7, RR = 8, RA = 9, RE = 10, HL = 11, KL = 12, HR = 13, KR = 14, RP = 16, HA = 17;
/** One key: time, hips x y z, heading (0 forward, positive outward), lean, sway, head, legs apart, outer foot x y z, inner foot x y z, outer arm forward, out, elbow, inner arm the same. */
export const KEY = 21;
const NV = KEY - 1;

export const WAYS = {
  firePickup: [
    [0, 0.43, 0.868, 0.103, 0, -0.256, 0, -0.124, 0.02, 0.527, 0.544, 0.753, 0.447, 0.542, 0.643, 0, -0.118, 1.366, 0.266, -0.236, 0.378],
    [0.55, 0.409, 0.854, 0.193, 0.517, 0.022, -0.35, -0.13, 0.35, 0.927, 0.742, 0.78, 0.447, 0.542, 0.643, 0.098, 0.06, 1.377, 0.077, -0.174, 0.373],
    [1.05, 0.85, 0.936, 0.332, 0.8, 0.717, -0.4, 0.238, 0.208, 1.12, 0, 0.219, 0.836, 0.636, 0.643, 0.255, 0.12, 1.238, 0.145, -0.034, 0.442],
    [1.5, 0.98, 0.91, 0.296, 0.933, 0.217, 0.001, 0.105, 0.006, 1.12, 0, 0.219, 1.139, 0.645, 0.516, 0.207, 0.115, 0.923, 0.139, -0.132, 0.496],
    [1.95, 1.049, 0.873, 0.433, 2.2, 0.048, 0.003, 0.018, 0.08, 1.12, 0, 0.219, 1.342, 0, 0.479, 0.169, 0.107, 0.448, 0.276, -0.025, 0.541],
    [2.4, 1.211, 0.893, 0.349, 1.833, 0.03, 0, 0, 0.03, 1.12, 0, 0.219, 1.342, 0, 0.479, 0.115, 0.084, 0.237, 0.113, 0.087, 0.4],
  ],
  firePickupRear: [
    [0, 0.43, 0.87, -0.736, 0, -0.282, 0, -0.35, 0.02, 0.531, 0.532, -0.246, 0.45, 0.556, -0.343, 0.992, 0.31, 0.849, 0.204, -0.082, 0.759],
    [0.55, 0.35, 0.856, -0.625, 0.972, 0.792, -0.35, -0.4, 0.35, 1.043, 0.669, -0.275, 0.45, 0.556, -0.343, 0.926, 0.351, 0.77, 0.293, 0.115, 0.738],
    [1.05, 0.849, 0.905, -0.749, 0.8, 0.443, 0.139, 0.061, 0.188, 1.108, 0, -0.847, 0.85, 0.616, -0.343, 0.737, 0.316, 0.691, 0.342, 0.097, 0.652],
    [1.5, 0.978, 0.918, -0.75, 0.9, 0.417, -0.167, 0.018, 0.003, 1.108, 0, -0.847, 1.134, 0.645, -0.553, 0.656, 0.181, 0.667, 0.392, 0.113, 0.537],
    [1.95, 1.036, 0.869, -0.656, 1.801, 0.141, -0.012, -0.046, 0.098, 1.108, 0, -0.847, 1.341, 0, -0.56, 0.275, 0.206, 0.597, 0.337, 0.069, 0.431],
    [2.4, 1.204, 0.893, -0.703, 2.103, 0.03, 0, 0, 0.03, 1.108, 0, -0.847, 1.341, 0, -0.56, 0.105, 0.165, 0.374, 0.12, 0.081, 0.296],
  ],
  // The inner arm folds up and out as the knee passes through the door.
  medicalCar: [
    [0, 0.43, 0.764, 0.113, 0, -0.234, 0, 0.089, 0.02, 0.532, 0.446, 0.759, 0.425, 0.432, 0.63, 0.398, 0.015, 1.072, 0.59, 0.248, 0.401],
    [0.55, 0.419, 0.759, 0.224, 0.598, 0.041, -0.319, 0.17, 0.35, 0.964, 0.683, 0.84, 0.425, 0.432, 0.63, 0.357, 0.23, 0.98, 0.24, 0.20, 0.95],
    [1.05, 0.79, 0.855, 0.346, 0.8, 0.701, -0.387, 0.205, 0.237, 1.176, 0, 0.289, 0.825, 0.569, 0.63, 0.28, 0.19, 0.846, 0.42, 0.13, 1.05],
    [1.5, 1.002, 0.892, 0.333, 0.925, 0.276, -0.029, -0.195, 0.03, 1.176, 0, 0.289, 1.143, 0.585, 0.525, 0.366, 0.07, 0.687, 0.24, 0.15, 1.03],
    [1.95, 1.023, 0.861, 0.432, 1.863, 0.081, 0.112, -0.028, 0.025, 1.176, 0, 0.289, 1.286, 0, 0.491, 0.288, 0.04, 0.532, 0.033, 0.06, 0.70],
    [2.4, 1.211, 0.893, 0.39, 1.724, 0.03, 0, 0, 0.03, 1.176, 0, 0.289, 1.286, 0, 0.491, 0.041, 0.108, 0.309, 0.036, 0.08, 0.4],
  ],
  medicalCarRear: [
    [0, 0.43, 0.782, -0.771, 0, 0.12, 0, 0.159, 0.02, 0.518, 0.412, -0.275, 0.423, 0.46, -0.379, 0.41, 0.112, 0.974, 0.342, -0.317, 0.463],
    [0.55, 0.408, 0.878, -0.794, 0.553, 0.751, 0.018, 0.409, 0.337, 0.904, 0.642, -0.298, 0.423, 0.46, -0.379, 0.46, -0.07, 1.249, 0.297, -0.431, 0.628],
    [1.05, 0.87, 0.869, -0.551, 1.121, 0.355, -0.164, 0.004, 0.222, 1.203, 0, -0.759, 0.655, 0.508, -0.379, 0.311, -0.442, 0.695, 0.263, -0.367, 0.682],
    [1.5, 1.22, 0.887, -0.549, 2.076, 0.214, -0.06, 0.015, 0.102, 1.203, 0, -0.759, 0.896, 0.709, -0.366, 0.173, -0.194, 0.879, 0.225, -0.025, 0.753],
    [1.95, 1.203, 0.895, -0.655, 1.983, 0.041, -0.005, 0.004, 0.016, 1.203, 0, -0.759, 1.287, 0, -0.564, 0.075, -0.069, 0.492, 0.161, 0.109, 0.582],
    [2.4, 1.225, 0.893, -0.661, 1.917, 0.03, 0, 0, 0.03, 1.203, 0, -0.759, 1.287, 0, -0.564, 0.102, 0.135, 0.396, 0.101, 0.137, 0.4],
  ],
  ambulance: [
    [0, 0.47, 1.161, 1.408, 0, 0.117, 0, 0.263, 0.02, 0.617, 0.762, 1.688, 0.459, 0.678, 1.549, 0.144, 0.107, 0.753, 0.203, 0.242, 0.699],
    [0.55, 0.665, 1.29, 1.41, 1.135, 0.032, 0.062, -0.133, 0.26, 1.136, 1.002, 1.525, 0.459, 0.678, 1.549, 0.065, -0.156, 1.072, 0.169, -0.038, 0.673],
    [1.05, 0.91, 0.809, 1.287, 1.9, 0.012, -0.019, 0.279, 0.028, 1.216, 0, 1.048, 0.468, 0.678, 1.549, 1.115, 0.251, 0.758, 0.497, -0.479, 1.662],
    [1.5, 0.954, 0.723, 1.28, 1.99, 0.092, -0.056, -0.291, 0.021, 1.216, 0, 1.048, 0.66, 0.665, 1.564, 1.209, 0.446, 0.255, 0.788, -0.49, 0.577],
    [1.95, 1.143, 0.89, 1.17, 1.859, 0.656, -0.109, 0.279, 0.028, 1.216, 0, 1.048, 1.228, 0, 1.265, 0.761, -0.339, 1.178, 0.181, -0.185, 1.623],
    [2.4, 1.202, 0.893, 1.156, 2.009, 0.03, 0, 0, 0.03, 1.216, 0, 1.048, 1.228, 0, 1.265, 0.108, 0.123, 0.176, 0.003, 0.092, 0.269],
  ],
  rescueTruck: [
    [0, 0.477, 1.134, 1.591, 0, -0.156, 0, 0.18, 0.02, 0.525, 0.762, 2.076, 0.506, 0.672, 1.729, 0.695, 0.478, 1.691, 0.142, -0.074, 0.419],
    [0.55, 0.653, 1.29, 1.659, 1.2, -0.12, 0.018, -0.395, 0.09, 1.197, 1.013, 1.769, 0.506, 0.672, 1.729, 0.087, 0.084, 1.653, 0.727, -0.061, 0.661],
    [1.05, 1.01, 0.874, 1.469, 1.873, 0.183, -0.016, 0.128, 0.019, 1.24, 0, 1.295, 0.782, 0.672, 1.729, 0.473, -0.052, 1.23, 0.911, 0.029, 1.649],
    [1.5, 1.24, 0.884, 1.442, 1.829, 0.124, 0.13, -0.053, 0.072, 1.24, 0, 1.295, 0.882, 0.79, 1.604, 0.481, -0.008, 0.574, 0.802, -0.251, 0.757],
    [1.95, 1.133, 0.873, 1.43, 1.837, 0.316, 0.055, 0.019, 0.037, 1.24, 0, 1.295, 1.31, 0, 1.51, 0.382, 0.037, 0.399, 0.409, -0.494, 0.45],
    [2.4, 1.255, 0.893, 1.402, 1.641, 0.03, 0, 0, 0.03, 1.24, 0, 1.295, 1.31, 0, 1.51, 0.085, 0.09, 0.318, 0.12, 0.126, 0.242],
  ],
  craneFlatbed: [
    [0, 0.589, 1.43, 3.06, 0, -0.189, 0, 0.1, 0.058, 0.749, 0.954, 3.52, 0.61, 1.022, 3.515, 0.372, -0.099, 0.606, 0.588, 0.082, 0.295],
    [0.6, 0.893, 1.449, 3.484, 1.144, -0.034, 0.037, -0.043, 0.053, 1.286, 1.09, 3.545, 0.61, 1.022, 3.515, 0.373, -0.107, 0.628, 0, -0.248, 0.922],
    [1.25, 0.983, 1.401, 3.632, 0.898, 0, -0.069, -0.051, 0, 1.159, 0.547, 3.71, 0.608, 1.175, 3.515, 0.164, -0.22, 0.659, 0.541, -0.438, 0.792],
    [1.75, 1.35, 1.322, 3.649, 2.172, 0.074, -0.296, 0.079, 0.002, 1.159, 0.547, 3.71, 1.474, 0.729, 3.725, 0.136, -0.456, 0.615, 0.739, 0.486, 1.032],
    [2.35, 1.517, 0.89, 3.587, 2.139, 0.287, -0.018, -0.119, 0.024, 1.159, 0.547, 3.71, 1.619, 0, 3.643, 0.188, -0.201, 0.42, 0.326, -0.054, 1.476],
    [2.95, 1.582, 0.893, 3.511, 2.142, 0.03, 0, 0, 0.03, 1.585, 0, 3.379, 1.619, 0, 3.643, 0.043, 0.088, 0.234, 0.021, 0.08, 0.394],
  ],
  ambulanceMiddle: [
    [0, 0.005, 1.201, 1.487, 0, 0.11, 0.011, -0.094, 0.35, 0.267, 0.702, 1.715, -0.276, 0.702, 1.677, 1.4, -0.4, 1.008, 0.155, -0.046, 0.507],
    [0.5, 0.142, 1.53, 1.583, -0.534, -0.211, 0.176, -0.093, 0.304, 0.328, 0.695, 1.91, -0.259, 0.792, 1.677, 0.796, -0.146, 1.022, 0.157, 0.033, 0.513],
    [1, 0.303, 1.457, 1.403, -0.143, 0.087, 0.204, 0.016, 0.35, 0.617, 0.762, 1.688, 0.004, 1.097, 1.799, 1.054, 0.008, 0.894, 0.172, 0.108, 0.635],
    [1.5, 0.47, 1.161, 1.408, 0, 0.117, 0, 0.263, 0.02, 0.617, 0.762, 1.688, 0.459, 0.678, 1.549, 0.144, 0.107, 0.753, 0.203, 0.242, 0.699],
    [2.05, 0.665, 1.29, 1.41, 1.135, 0.032, 0.062, -0.133, 0.26, 1.136, 1.002, 1.525, 0.459, 0.678, 1.549, 0.065, -0.156, 1.072, 0.169, -0.038, 0.673],
    [2.55, 0.91, 0.809, 1.287, 1.9, 0.012, -0.019, 0.279, 0.028, 1.216, 0, 1.048, 0.468, 0.678, 1.549, 1.115, 0.251, 0.758, 0.497, -0.479, 1.662],
    [3, 0.954, 0.723, 1.28, 1.99, 0.092, -0.056, -0.291, 0.021, 1.216, 0, 1.048, 0.66, 0.665, 1.564, 1.209, 0.446, 0.255, 0.788, -0.49, 0.577],
    [3.45, 1.143, 0.89, 1.17, 1.859, 0.656, -0.109, 0.279, 0.028, 1.216, 0, 1.048, 1.228, 0, 1.265, 0.761, -0.339, 1.178, 0.181, -0.185, 1.623],
    [3.9, 1.202, 0.893, 1.156, 2.009, 0.03, 0, 0, 0.03, 1.216, 0, 1.048, 1.228, 0, 1.265, 0.108, 0.123, 0.176, 0.003, 0.092, 0.269],
  ],
  rescueTruckMiddle: [
    [0, 0.006, 1.166, 1.568, 0, 0.396, 0.015, -0.209, 0.35, 0.245, 0.702, 2.116, -0.244, 0.702, 1.802, 1.295, -0.4, 0.99, 0.494, -0.066, 0.427],
    [0.5, 0, 1.449, 1.727, -0.042, 0.441, -0.007, 0.093, 0.35, 0.244, 0.915, 2.141, -0.321, 0.713, 1.802, 1.324, -0.331, 0.5, 0.226, -0.019, 0.417],
    [1, 0.132, 1.473, 1.665, 0.25, 0.771, 0.069, 0.256, 0.294, 0.525, 0.762, 2.076, -0.039, 1.119, 1.963, 0.035, 0.194, 0.253, 0.256, -0.03, 0.424],
    [1.5, 0.477, 1.134, 1.591, 0, -0.156, 0, 0.18, 0.02, 0.525, 0.762, 2.076, 0.506, 0.672, 1.729, 0.695, 0.478, 1.691, 0.142, -0.074, 0.419],
    [2.05, 0.653, 1.29, 1.659, 1.2, -0.12, 0.018, -0.395, 0.09, 1.197, 1.013, 1.769, 0.506, 0.672, 1.729, 0.087, 0.084, 1.653, 0.727, -0.061, 0.661],
    [2.55, 1.01, 0.874, 1.469, 1.873, 0.183, -0.016, 0.128, 0.019, 1.24, 0, 1.295, 0.782, 0.672, 1.729, 0.473, -0.052, 1.23, 0.911, 0.029, 1.649],
    [3, 1.24, 0.884, 1.442, 1.829, 0.124, 0.13, -0.053, 0.072, 1.24, 0, 1.295, 0.882, 0.79, 1.604, 0.481, -0.008, 0.574, 0.802, -0.251, 0.757],
    [3.45, 1.133, 0.873, 1.43, 1.837, 0.316, 0.055, 0.019, 0.037, 1.24, 0, 1.295, 1.31, 0, 1.51, 0.382, 0.037, 0.399, 0.409, -0.494, 0.45],
    [3.9, 1.255, 0.893, 1.402, 1.641, 0.03, 0, 0, 0.03, 1.24, 0, 1.295, 1.31, 0, 1.51, 0.085, 0.09, 0.318, 0.12, 0.126, 0.242],
  ],
  craneFlatbedMiddle: [
    [0, -0.719, 1.455, 3.079, 0, -0.164, -0.089, 0.023, 0.009, -0.626, 0.962, 3.611, -0.839, 0.962, 3.628, 0.741, 0.333, 1.031, 0.886, 0.314, 0.688],
    [0.6, -0.316, 1.72, 3.127, -0.103, 0.149, -0.181, 0.023, 0.247, -0.165, 1.403, 3.366, -0.593, 1.051, 3.628, 0.566, 0.309, 0.539, 0.908, 0.309, 0.761],
    [1.3, 0.62, 1.801, 3.284, -0.164, 0.699, 0.164, 0.105, 0.112, 0.749, 0.954, 3.52, 0.453, 1.465, 3.543, 0.606, -0.159, 0.922, 0.549, 0.254, 0.491],
    [1.9, 0.589, 1.43, 3.06, 0, -0.189, 0, 0.1, 0.058, 0.749, 0.954, 3.52, 0.61, 1.022, 3.515, 0.372, -0.099, 0.606, 0.588, 0.082, 0.295],
    [2.5, 0.893, 1.449, 3.484, 1.144, -0.034, 0.037, -0.043, 0.053, 1.286, 1.09, 3.545, 0.61, 1.022, 3.515, 0.373, -0.107, 0.628, 0, -0.248, 0.922],
    // Lift the trailing boot over the sill as the middle rider turns.
    // The outside foot stays on the step until the inside one lands.
    [3.15, 0.983, 1.401, 3.632, 0.898, 0, -0.069, -0.051, 0, 1.159, 0.547, 3.71, 0.608, 1.235, 3.515, 0.164, -0.22, 0.659, 0.541, -0.438, 0.792],
    [3.65, 1.35, 1.322, 3.649, 2.172, 0.074, -0.296, 0.079, 0.002, 1.159, 0.547, 3.71, 1.474, 0.789, 3.725, 0.136, -0.456, 0.615, 0.739, 0.486, 1.032],
    [4.25, 1.517, 0.89, 3.587, 2.139, 0.287, -0.018, -0.119, 0.024, 1.159, 0.547, 3.71, 1.619, 0, 3.643, 0.188, -0.201, 0.42, 0.326, -0.054, 1.476],
    [4.85, 1.582, 0.893, 3.511, 2.142, 0.03, 0, 0, 0.03, 1.585, 0, 3.379, 1.619, 0, 3.643, 0.043, 0.088, 0.234, 0.021, 0.08, 0.394],
  ],
};

/** Slopes for a curve through the keys that never swings past them: a foot that stands, stands still. hands: the rows give places for both hands instead of angles. */
function prepare(rows, hands = false) {
  const n = rows.length, T = new Float64Array(n), V = new Float64Array(n * NV), M = new Float64Array(n * NV);
  for (let i = 0; i < n; i++) { T[i] = rows[i][0]; for (let k = 0; k < NV; k++) V[i * NV + k] = rows[i][k + 1]; }
  for (let i = 1; i < n - 1; i++) for (let k = 0; k < NV; k++) {
    const h0 = T[i] - T[i - 1], h1 = T[i + 1] - T[i], a = (V[i * NV + k] - V[(i - 1) * NV + k]) / h0, b = (V[(i + 1) * NV + k] - V[i * NV + k]) / h1;
    M[i * NV + k] = a * b <= 0 ? 0 : 3 * (h0 + h1) / ((2 * h1 + h0) / a + (h1 + 2 * h0) / b);
  }
  // which foot stands (on the ground, the step, the floor of the cab) between one key and the next: the outer one 1, the inner one 2
  const stands = new Uint8Array(n);
  if (hands) for (let i = 0; i < n - 1; i++) for (let k = 0; k < 2; k++) { const o = 8 + k * 3; let d = 0; for (let q = 0; q < 3; q++) d += Math.abs(V[i * NV + o + q] - V[(i + 1) * NV + o + q]); if (d < 1e-6) stands[i] |= 1 << k; }
  // Turn each boot while it clears the sill. Keep both ends of the
  // turn in the free swing so a shoe on a step keeps its heading.
  const inside = Math.min(rows[0][10], rows[0][13]) - .12;
  const pivot = [];
  if (hands) for (let k = 0; k < 2; k++) {
    const y = 10 + 3 * k;
    for (let i = 0; i < n - 1; i++) {
      if (rows[i][y] <= inside || rows[i + 1][y] > inside) continue;
      let a = i, b = i + 1;
      while (a > 0 && !(stands[a - 1] >> k & 1)) a--;
      while (b < n - 1 && !(stands[b] >> k & 1)) b++;
      const mid = T[i] + (T[i + 1] - T[i]) * (rows[i][y] - inside) / (rows[i][y] - rows[i + 1][y]);
      const span = Math.min(.34, T[b] - T[a]);
      // Lead with the inside toe. It must already point forward when
      // it passes the lower corner of the dashboard on the way in.
      const start = Math.max(T[a], Math.min(mid - (k ? .2 : .5) * span, T[b] - span));
      // Contact ramps up just before the planted key. Finish the turn
      // while the sole is still clear, also when playing in reverse.
      pivot[k] = { start, span: Math.min(span, T[b] - start - Math.min(.07, .2 * span)) };
      break;
    }
  }
  return { n, T, V, M, hands, stands, pivot, time: T[n - 1], x: V[(n - 1) * NV], z: V[(n - 1) * NV + 2], turn: V[(n - 1) * NV + 3] };
}
export const makeWay = prepare;

const cache = new Map();
const cacheIn = new Map();
/**
 * middle: the third one of a cab with a single row, who slides over once the seat beside the door is empty.
 * inward: getting in is a movement of its own (rescue-boarding-in.js), but it is kept like the other one, from the seat to the ground, and played
 * from its end. Into and out of the high cab of the crane truck they climb facing it, so that both ways are the same.
 */
export function boardWay(kind, door, middle = false, inward = false) {
  const key = kind + (door > 1 ? "Rear" : "") + (middle ? "Middle" : ""), climbs = inward || kind === "craneFlatbed", kept = climbs ? cacheIn : cache;
  let w = kept.get(key);
  if (!w) { const own = climbs ? WAYS_IN[key] ?? WAYS_IN[kind] : null, rows = own ?? WAYS[key] ?? WAYS[kind]; if (!rows) return null; kept.set(key, w = prepare(rows, !!own)); if (own && middle) { const a = WAYS_IN[kind]?.[0], i = a ? rows.findIndex((r) => r[1] === a[1] && r[2] === a[2] && r[3] === a[3]) : 0; w.slid = i > 0 ? rows[i][0] : 0; } }
  return w;
}

const GUIDE = new Float64Array(3);
const Q = new Float64Array(NV), G = new Float64Array(3), LEG = new Float64Array(3), HAND = new Float64Array(6), LOAD = new Float64Array(2);
const ease = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
/** How much of the weight each foot carries where it stands: comes and goes within a tenth of a second at both ends of its stand. */
function loads(w, t) {
  let i = 0; while (i < w.n - 2 && t > w.T[i + 1]) i++;
  for (let k = 0; k < 2; k++) {
    if (!(w.stands[i] >> k & 1)) { LOAD[k] = 0; continue; }
    let a = i, b = i + 1; while (a > 0 && w.stands[a - 1] >> k & 1) a--; while (b < w.n - 1 && w.stands[b] >> k & 1) b++;
    LOAD[k] = Math.min(ease((t - w.T[a]) / 0.1), b < w.n - 1 ? ease((w.T[b] - t) / 0.1) : 1);
  }
}
function at(w, t) {
  let i = 0;
  while (i < w.n - 2 && t > w.T[i + 1]) i++;
  const h = w.T[i + 1] - w.T[i], u = Math.min(1, Math.max(0, (t - w.T[i]) / h)), u2 = u * u, u3 = u2 * u, a = i * NV, b = a + NV;
  const p0 = 2 * u3 - 3 * u2 + 1, p1 = 3 * u2 - 2 * u3, m0 = (u3 - 2 * u2 + u) * h, m1 = (u3 - u2) * h;
  for (let k = 0; k < NV; k++) Q[k] = p0 * w.V[a + k] + p1 * w.V[b + k] + m0 * w.M[a + k] + m1 * w.M[b + k];
}
/** The key t seconds after the seat (20 numbers as in KEY, without the time), for somebody who moves by other means. Always the same array. */
export function wayAt(way, t) { at(way, t); return Q; }
/** A point of the vehicle in the world. What is on the ground beside it (low 1) stands on the real ground. */
function place(e, ground, x, y, z, low) {
  G[0] = e[0] * x + e[4] * y + e[8] * z + e[12]; G[1] = e[1] * x + e[5] * y + e[9] * z + e[13]; G[2] = e[2] * x + e[6] * y + e[10] * z + e[14];
  if (low > 0) { const g = ground(G[0], G[2]); if (g === g) G[1] += (g + y - G[1]) * low; }
}
/** Hip and knee that bring the foot `ahead` of the hip and `down` below it; LEG[2] is how far down it really is. */
function leg(ahead, down) {
  const r = Math.min(0.849, Math.max(0.30, Math.hypot(ahead, down))), hip = Math.atan2(ahead, down) + Math.acos((THIGH * THIGH + r * r - SHIN * SHIN) / (2 * THIGH * r));
  const knee = Math.PI - Math.acos((THIGH * THIGH + SHIN * SHIN - r * r) / (2 * THIGH * SHIN));
  LEG[0] = hip; LEG[1] = knee; LEG[2] = THIGH * Math.cos(hip) + SHIN * Math.cos(hip - knee);
}

/** Where they are t seconds after they began to get out: angles in P; place, heading and roll in out. On a seat they lean with the vehicle, on their feet they stand upright. */
export function boardAt(w, body, yaw, door, t, scale, ground, P, out, contacts = null) {
  at(w, t); if (w.hands) loads(w, t);
  const g = door & 1 ? -1 : 1, e = body.elements, sill = Math.max(0.2, w.V[8 + 1]), first = w.V[0], edge = Math.min(1, Math.max(0, (Q[0] - first) / Math.max(0.1, w.x - first))), k0 = edge * edge;
  place(e, ground, g * Q[0], Q[1] + (scale - 1) * 0.89 * k0, Q[2], k0); // on their feet the tall ones stand taller
  const x = G[0], y = G[1], z = G[2], h = yaw + g * Q[3], sh = Math.sin(h), ch = Math.cos(h), ca = Math.cos(Q[7]);
  const ux = e[4] * (1 - k0), uy = e[5] * (1 - k0) + k0, uz = e[6] * (1 - k0), ul = Math.hypot(ux, uy, uz) || 1, side = (ux * ch - uz * sh) / ul, ahead = (ux * sh + uz * ch) / ul, up = uy / ul; // up, in their own axes
  const pitch = Math.atan2(ahead, up), roll = -Math.asin(side), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll);
  const Ux = ux / ul, Uy = up, Uz = uz / ul, Fx = sh * cp, Fy = -sp, Fz = ch * cp;
  P.fill(0);
  P[SB] = Q[4]; P[SR] = g * Q[5]; P[HP] = Q[6]; P[HA] = Q[7]; P[RP] = pitch;
  let low = 0;
  for (let k = 0; k < 2; k++) { // the outer leg is the left one on the left side
    const o = 8 + k * 3, left = k === 0 === g > 0;
    place(e, ground, g * Q[o], Q[o + 1], Q[o + 2], 1 - Math.min(1, Math.max(0, Q[o + 1] / sill)));
    if (contacts) {
      // The old sagittal angles alone lose sideways placement as the hips
      // turn. Pass the world contact to the same two-link solver as walking.
      const j = left ? 0 : 5, u = w.hands ? Math.max(LOAD[k] * (Q[o + 1] > 0.1 ? 0.85 : 1) /* a step carries him, but it is not the road */, 1 - Q[o + 1] / 0.15, 0.85 * Math.min(1, Math.max(0, t - (w.slid || 0)) / 0.3)) /* and in the air it goes where it is meant to go */ : Math.max(0, 1 - Q[o + 1] / 0.15);
      contacts[j] = G[0]; contacts[j + 1] = G[1]; contacts[j + 2] = G[2];
      const pivot = w.pivot[k];
      const turn = pivot ? ease((t - pivot.start) / pivot.span) : 1;
      contacts[j + 3] = yaw + g * w.turn * turn + (left ? 0.10 : -0.10);
      contacts[j + 4] = u * u * (3 - 2 * u);
    }
    const dx = G[0] - x, dy = G[1] - y, dz = G[2] - z;
    leg((dx * Fx + dy * Fy + dz * Fz) / scale, (-(dx * Ux + dy * Uy + dz * Uz) - HIP_H * scale) / scale / ca);
    P[left ? HL : HR] = LEG[0]; P[left ? KL : KR] = LEG[1]; low = Math.max(low, LEG[2]);
    const a = 14 + k * 3; if (w.hands) { place(e, ground, g * Q[a], Q[a + 1], Q[a + 2], 0); HAND[k * 3] = G[0]; HAND[k * 3 + 1] = G[1]; HAND[k * 3 + 2] = G[2]; } else { P[left ? LR : RR] = Q[a]; P[left ? LA : RA] = Q[a + 1]; P[left ? LE : RE] = Q[a + 2]; }
  }
  const tall = scale * (HIP_H + low * ca);
  out[0] = x - Ux * tall; out[1] = y - Uy * tall; out[2] = z - Uz * tall; out[3] = h; out[4] = cr < 1 ? roll : 0;
  if (w.hands) for (let k = 0; k < 2; k++) armTo(P, k === 0 === g > 0 ? 1 : -1, out[0], out[1], out[2], h, scale, HAND[k * 3], HAND[k * 3 + 1], HAND[k * 3 + 2], 0.35); // a hand that holds on to something stays there
  if (w.hands) for (const k of [LR, RR]) if (P[k] < -1.7) P[k] += 2 * Math.PI; else if (P[k] > 4.4) P[k] -= 2 * Math.PI; // a little behind the head, not once round by the front
}

// One right-handed carry, mirrored door frames. The right arm comes
// across the shirt on one side and around the door post on the other.
const LT = 18, RT = 19, RELEASE = 2.40, SEATED = 1.23;
const between = (a, b, u) => a + (b - a) * u;

/** Start raising the case while the door opens. The boots still walk. */
export function liftBag(P, door, yaw, t, approach = yaw) {
  const right = door & 1, u = ease(t / .885), arc = Math.sin(Math.PI * u);
  const turn = ease((-yaw - .80) / .54);
  P.fill(0);
  P[LR] = .04; P[LA] = .06; P[LE] = .28;
  P[SB] = .04 * arc;
  P[SY] = (right ? -.007 : .46) * u + .28 * turn * ease(t / .42);
  P[RR] = .40 * u + .118 * arc;
  P[RA] = between(.31, right ? -.145 : .06, u) + .158 * arc;
  P[RE] = between(.12, 1.34, u);
  P[RT] = .32 * u;
  const facing = right ? ease((approach - 1.05) / .17) : 0;
  if (facing) {
    // On a square approach to the right door, swing the bag behind
    // the hip so that the edge of the door clears it. Turn the long
    // edge across the chest only after it passes the raised knee.
    const away = ease(t / .21) * (1 - ease((t - .235) / .47));
    P[RR] -= .59 * facing * away;
    P[RA] += .18 * facing * ease(t / .41) * (1 - ease((t - .65) / .23));
    P[RE] += .25 * facing * ease((t - .355) / .34) * (1 - ease((t - .695) / .26));
  } else if (!right) {
    P[RA] -= .108 * turn * ease(t / .44);
    P[RE] += .29 * turn * ease(t / .40);
  }
  return between(ease((t - .205) / .38), ease((t - .265) / .76), facing);
}

/**
 * Overlay the medical bag on the way into the front seat. Called just
 * after boardAt, which supplies the ordinary hand contacts in HAND.
 * t counts down. The last walking step lasts .45 s before t starts.
 * Keep the load on the door side of the knee. Release it at the hook
 * and recover both hands to the normal braced entry and seated pose.
 */
export function boardBag(body, panel, door, t, elapsed, scale, P, root) {
  const right = door & 1, side = right ? -1 : 1;
  const back = ease((t - SEATED) / (RELEASE - SEATED));
  if (back) {
    const turn = ease(elapsed / 1.02);
    P[SY] = (right ? between(-.007, -.74, turn) : between(.46, 1.20, turn)) * back;

    // Let the free hand find support instead of snapping from the walk.
    // On the right, aim at the A-post ahead of the shoulder. A point
    // alongside the neck would fold the elbow back as the head dips.
    const i = right ? 3 : 0, brace = ease((t - SEATED) / (right ? .56 : .72));
    const near = ease(elapsed / .79);
    if (right) place(body.elements, null, -.905, 1.44, .383, 0);
    else place(body.elements, null, 1.54, 1.13, .66, 0);
    armTo(P, 1, root[0], root[1], root[2], root[3], scale,
      between(HAND[i], G[0], brace), between(HAND[i + 1], G[1], brace), between(HAND[i + 2], G[2], brace), right ? .22 : .16, true);
    if (P[LR] < -1.7) P[LR] += 2 * Math.PI;
    else if (P[LR] > 4.4) P[LR] -= 2 * Math.PI;
    P[LR] = between(.04, P[LR], near);
    P[LA] = between(.06, P[LA], near);
    P[LE] = between(.28, P[LE], near);
    P[LT] *= near;
  }

  if (!right && t <= RELEASE) {
    // Follow the knee in, then put the right palm on the original support.
    const around = ease((t - 1.36) / .60);
    place(body.elements, null, .511 + .609 * around, 1.089 + .06 * around, .566 + .07 * around, 0);
    let x = G[0], y = G[1], z = G[2];
    if (back) {
      place(panel.elements, null, .674, 1.01, .568, 0);
      x = between(x, G[0], back); y = between(y, G[1], back); z = between(z, G[2], back);
    } else {
      const reach = ease((t - .77) / .46);
      x = between(HAND[3], x, reach); y = between(HAND[4], y, reach); z = between(HAND[5], z, reach);
    }
    armTo(P, -1, root[0], root[1], root[2], root[3], scale, x, y, z, .35 + .48 * ease(t / .64), true);
    P[RA] = Math.max(P[RA], -.245);
  } else if (back) {
    const held = t > RELEASE, reach = ease(elapsed / .86) * back;
    const lift = held ? .40 : P[RR], out = held ? (right ? -.145 : .06) : P[RA];
    const elbow = held ? 1.34 : P[RE], twist = held ? .32 : P[RT];
    const high = ease((t - RELEASE) / .47);
    place(panel.elements, null, side * (.674 - .12 * high), 1.01 + .08 * high, .568, 0);
    armTo(P, -1, root[0], root[1], root[2], root[3], scale, G[0], G[1], G[2], .59, true);
    const delta = P[RR] - lift;
    P[RR] = lift + Math.atan2(Math.sin(delta), Math.cos(delta)) * reach;
    P[RA] = between(out, P[RA], reach);
    P[RE] = between(elbow, P[RE], reach);
    P[RT] = between(twist, P[RT], reach);
  }
  return t <= RELEASE;
}

// Once the case is hung, the near shoulder passes the post. Keep
// the elbow below the hand as it moves from the hook to the pull.
// A wrist-only solve can change sides twice over this short arc.
function handFromHook(body, panel, t, scale, P, root) {
  const blend = ease((2.32 - t) / .44) * ease((t - .21) / .29);
  if (!blend) return;
  const oldLift = P[RR], oldRoll = P[RA], oldBend = P[RE], oldTwist = P[RT];
  const across = ease((2.23 - t) / 2.04), inward = ease((2.18 - t) / 1.52);
  place(body.elements, null, between(-1.47, -.972, inward), .858, .271, 0);
  GUIDE.set(G);
  place(panel.elements, null, between(-.674, -.733, across), between(1.01, 1.037, across), between(.568, .807, across), 0);
  const e = body.elements, around = 4 * across * (1 - across);
  for (let q = 0; q < 3; q++) G[q] += around * (.066 * e[q] + .043 * e[4 + q] - .114 * e[8 + q]);
  braceArm(P, -1, root, scale, G[0], G[1], G[2], GUIDE);
  P[RR] = between(oldLift, P[RR], blend);
  P[RA] = between(oldRoll, P[RA], blend);
  P[RE] = between(oldBend, P[RE], blend);
  P[RT] = between(oldTwist, P[RT], blend);
}

/** Lead a closing front door from its interior pull. The hip and the
 * shoe contacts still follow the same return keys. t runs down to zero
 * as the medic sits, then the real hinge is the only remaining clock. */
export function pullDoor(body, panel, door, open, t, scale, P, root) {
  const side = door ? -1 : 1;
  P[HY] = side * .48 * ease((1.45 - t) / .69) * ease((open - .32) / .64);
  // Clear the header before the outside shoulder follows the door.
  // Keep the tuck through the lean even for the tallest medic.
  const duck = ease((1.35 - t) / .30) * ease((t + .17) / .32) * ease(open / .8);
  P[SB] += .23 * duck;
  const brace = ease((1.13 - t) / .76);
  if (!brace) {
    if (door) handFromHook(body, panel, t, scale, P, root);
    return;
  }
  const reach = ease((.98 - t) / .80) * ease(open / .35);
  const lean = ease((1.16 - t) / .72) * ease(open / .94);
  P[SB] = between(P[SB], .568 + .225 * duck, lean);
  P[SR] = between(P[SR], -side * .41, lean);
  P[SY] = between(P[SY], -side * .05, lean);
  P[HP] = between(P[HP], -.37, lean) - .18 * duck;
  // Inside hand on the wheel or the passenger's leg. Stay braced as
  // the other arm draws the door in, then settle with the seat.
  // The passenger rests on a thigh which rises with stature. The
  // driver's rim stays at the same vehicle coordinates for every build.
  const knee = Math.max(.939, .955 + .90 * (scale - 1));
  // Follow the rising knee, then settle once the hand has support.
  const clearKnee = ease(t / .107) * ease((.31 - t) / .17);
  const x = door ? -.294 : .243, y = door ? knee - .052 + .031 * lean + .019 * clearKnee : 1.076, z = door ? .427 : .521;
  const i = door ? LR : RR, j = door ? LT : RT;
  const turn = P[i], roll = P[i + 1], bend = P[i + 2], twist = P[j];
  // Bracing farther along the thigh keeps the elbow below the
  // shoulder at full reach. Guide it behind the crook of the knee.
  if (door) place(body.elements, null, -.27, .93, .08, 0);
  else place(body.elements, null, .15, .884, .141, 0);
  GUIDE.set(G);
  place(body.elements, null, x, y, z, 0);
  // Draw back behind the steering rim before curling the inside hand
  // over it. The door hand also passes above and behind the dashboard.
  const e = body.elements;
  const withdraw = door ? 0 : .17 * ease((1.15 - t) / .20) * ease((t - .45) / .37);
  const arc = 4 * reach * (1 - reach);
  for (let q = 0; q < 3; q++) {
    HAND[3 + q] += withdraw * (-e[8 + q] + .16 * e[4 + q] - .15 * e[q]);
    HAND[q] += arc * (.14 * e[4 + q] - .18 * e[8 + q]);
  }
  braceArm(P, -side, root, scale, between(HAND[3], G[0], brace),
    between(HAND[4], G[1], brace), between(HAND[5], G[2], brace), GUIDE);
  const fold = ease((1.13 - t) / .19);
  P[i] = between(turn, P[i], fold);
  P[i + 1] = between(roll, P[i + 1], fold);
  P[i + 2] = between(bend, P[i + 2], fold);
  P[j] = between(twist, P[j], fold);
  if (open < .35) {
    place(body.elements, null, side * (door ? .55 : .59), door ? .962 : 1.08, door ? .321 : .49, 0);
    HAND[0] = G[0]; HAND[1] = G[1]; HAND[2] = G[2];
  }
  place(panel.elements, null, side * .733, 1.037, .807, 0);
  armTo(P, side, root[0], root[1], root[2], root[3], scale,
    between(HAND[0], G[0], reach), between(HAND[1], G[1], reach),
    between(HAND[2], G[2], reach), .28, true, root[4] * reach);
  if (door) handFromHook(body, panel, t, scale, P, root);
}

// Reach for the front outside grip with the unladen hand. Once the
// door starts swinging, pull the glove around its trailing edge before
// the elbow folds. Keep the bag on the other side of the leg.
export const CAB_REACH = .68;
export function openDoor(panel, door, open, ahead, swing, near, scale, P, root, carYaw) {
  const lift = ease((CAB_REACH - near) / (CAB_REACH - .055));
  if (!lift) return;
  const reach = lift * (1 - ease((open + .065) / .965));
  const settle = lift * (1 - lift);
  const facing = (door ? .79 : -1.61) - (root[3] - carYaw);
  const twist = Math.atan2(Math.sin(facing), Math.cos(facing));
  P[RP] = (door ? .123 : .179) * reach;
  P[SB] = between(P[SB], door ? .569 : .743, reach);
  P[RA] = between(P[RA], door ? .359 : .437, reach);
  P[RR] += .32 * settle - (door ? .055 : .078) * ease(ahead / .32) * reach;
  P[SY] = between(P[SY], Math.max(-.765, Math.min(.6, twist)), reach);
  P[SR] = between(P[SR], -.09, reach);
  P[HP] = between(P[HP], door ? -.13 : -.22, reach);

  // Follow the handle for the first quarter of the swing. Then let
  // the panel run ahead, drawing the hand outward and back past it.
  const chase = ahead <= .24 ? ahead : .24 + .112 * Math.tanh((ahead - .24) / .112);
  const angle = swing * (ease(chase) - ease(open)), sin = Math.sin(angle), cos = Math.cos(angle);
  const out = (door ? .113 : .132) + (door ? .093 : .059) * ease((ahead - .176) / .27);
  const back = (door ? .958 : .909) + (door ? .186 : .192) * ease((ahead - .176) / .289);
  place(panel.elements, null, (door ? -1 : 1) * (.95 + cos * out + sin * back),
    door ? 1.008 : 1.023, 1.04 + sin * out - cos * back, 0);
  const turn = P[LR], roll = P[LA], bend = P[LE], twistArm = P[LT];
  armTo(P, 1, root[0], root[1], root[2], root[3], scale, G[0], G[1], G[2], .33, true);
  const curl = ease((ahead - .223) / .425);
  const draw = lift * (1 - ease((ahead - .46) / .457));
  P[LR] = between(turn, between(P[LR], door ? .485 : .003, curl), draw);
  P[LA] = between(roll, between(P[LA], door ? .159 : .188, curl), draw);
  P[LE] = between(bend, between(P[LE], door ? 1.05 : 1.29, curl), draw);
  P[LT] = between(twistArm, between(P[LT], .4, curl), draw);
}
