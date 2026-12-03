// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { loadProject, saveProject } from "../src/core/project";
import { buildPackage, unsafeExport } from "../src/core/ros/package";
import { generateSdf } from "../src/core/ros/sdf";
import { importUrdf } from "../src/core/ros/importUrdf";
import { newLink, newModel } from "../src/core/model";
import { cleanFileName, isSafeRelativePath } from "../src/core/paths";
import { validate } from "../src/core/validate";
import { importFiles } from "../src/app/io";
import { app } from "../src/store/app";
import { sampleRobot } from "./helpers";

/** A saved project with project.json fields overwritten, as a hostile file would. */
function tamperedProject(patch: (raw: Record<string, unknown>) => void): Uint8Array {
  const { model, meshes } = sampleRobot();
  const files = unzipSync(saveProject({ model, meshes }));
  const raw = JSON.parse(strFromU8(files["project.json"]));
  patch(raw);
  files["project.json"] = strToU8(JSON.stringify(raw));
  return zipSync(files);
}

describe("project files from untrusted sources", () => {
  it("replaces a mesh folder that leaves the package", () => {
    const { model } = loadProject(
      tamperedProject((raw) => (raw.meshDir = "../../.config/autostart")),
    );
    expect(model.meshDir).not.toContain("/");
    expect(model.meshDir).not.toContain("..");
  });

  it("replaces mesh file names and drops texture keys that are paths", () => {
    const { model } = loadProject(
      tamperedProject((raw) => {
        const meshes = raw.meshes as { file: string }[];
        meshes[0].file = "../../../evil.stl";
        const mats = raw.materials as { textures?: unknown }[];
        mats[0].textures = {
          source: "x",
          tile: 1,
          maps: { color: "../../x.png", normal: "n.png" },
        };
      }),
    );
    expect(model.meshes[0].file).toBe("evil.stl");
    expect(model.materials[0].textures?.maps).toEqual({ normal: "n.png" });
  });

  it("keeps cleaned mesh file names unique", () => {
    const { model } = loadProject(
      tamperedProject((raw) => {
        const meshes = raw.meshes as Record<string, unknown>[];
        meshes.push({ ...meshes[0], id: "msh_second", file: "a/base.stl" });
      }),
    );
    expect(model.meshes.map((m) => m.file)).toEqual(["base.stl", "base_2.stl"]);
  });

  it("refuses to export a package name that is not a ROS name", () => {
    const { model } = sampleRobot();
    model.packageName = "x'; __import__('os').system('id'); '";
    const files = buildPackage(model, new Map());
    expect(unsafeExport(model, files)).toMatch(/Package name/);
  });

  it("refuses to export a file path outside the package", () => {
    const { model } = sampleRobot();
    model.meshDir = "..";
    const files = buildPackage(model, new Map([["base.stl", new Uint8Array(84)]]));
    expect(unsafeExport(model, files)).toMatch(/outside the package/);
    expect(validate(model).some((i) => /Mesh folder/.test(i.message))).toBe(true);
  });

  it("still exports a capitalised package name from an imported URDF", () => {
    const { model } = sampleRobot();
    model.packageName = "Panda_description";
    const files = buildPackage(model, new Map([["base.stl", new Uint8Array(84)]]));
    expect(unsafeExport(model, files)).toBeNull();
  });

  it("accepts an ordinary package", () => {
    const { model } = sampleRobot();
    const files = buildPackage(model, new Map([["base.stl", new Uint8Array(84)]]));
    expect(unsafeExport(model, files)).toBeNull();
  });

  it("cleans file names to their last segment", () => {
    expect(cleanFileName("..\\..\\a b.stl", "x.stl")).toBe("a_b.stl");
    expect(cleanFileName("..", "x.stl")).toBe("x.stl");
    expect(isSafeRelativePath("meshes/base.stl")).toBe(true);
    expect(isSafeRelativePath("meshes/../base.stl")).toBe(false);
    expect(isSafeRelativePath("/etc/passwd")).toBe(false);
  });
});

describe("CMakeLists.txt", () => {
  it("installs no mesh folder for a robot made of primitives", () => {
    const model = newModel("prim_bot");
    const base = newLink("base_link");
    base.visuals.push({
      id: "v1",
      name: "",
      origin: { xyz: [0, 0, 0], rpy: [0, 0, 0] },
      geometry: { type: "box", size: [0.1, 0.1, 0.1] },
      materialId: null,
    });
    model.links.push(base);
    const files = buildPackage(model, new Map());
    const cmake = files.get("CMakeLists.txt") as string;
    expect(cmake).toMatch(/install\(DIRECTORY config launch rviz sdf urdf worlds\n/);
    expect(cmake).not.toContain("meshes");
  });

  it("installs the mesh folder when meshes are exported", () => {
    const { model } = sampleRobot();
    const files = buildPackage(model, new Map([["base.stl", new Uint8Array(84)]]));
    expect(files.get("CMakeLists.txt")).toContain(" meshes ");
  });
});

describe("URDF import", () => {
  it("rotates an inertia tensor given in a rotated inertial frame", () => {
    const xml = `<robot name="r"><link name="a"><inertial>
      <origin xyz="0 0 0" rpy="0 0 ${Math.PI / 2}"/><mass value="1"/>
      <inertia ixx="1" iyy="2" izz="3" ixy="0" ixz="0" iyz="0"/>
    </inertial></link></robot>`;
    const I = importUrdf(xml, () => undefined).model.links[0].inertial.inertia;
    // A quarter turn about Z swaps the X and Y moments.
    expect(I.ixx).toBeCloseTo(2, 6);
    expect(I.iyy).toBeCloseTo(1, 6);
    expect(I.izz).toBeCloseTo(3, 6);
    expect(I.ixy).toBeCloseTo(0, 6);
  });
});

describe("SDF", () => {
  const sdfFor = (type: "planar" | "floating") => {
    const { model } = sampleRobot();
    model.links[1].joint.type = type;
    return generateSdf(model);
  };

  it.each(["planar", "floating"] as const)("leaves %s joints out", (type) => {
    const sdf = sdfFor(type);
    expect(sdf).not.toMatch(/type="(planar|ball)"/);
    expect(sdf).toContain(`URDF ${type} joint has no SDF equivalent`);
    expect(sdf.match(/<joint /g)).toHaveLength(1);
  });

  it("does not write a link named world, and fixes the model to it", () => {
    const { model } = sampleRobot();
    const world = newLink("world");
    model.links.unshift(world);
    model.links[1].parentId = world.id;
    model.links[1].joint.type = "fixed";
    const sdf = generateSdf(model);
    expect(sdf).not.toContain('<link name="world">');
    expect(sdf).toContain("<parent>world</parent>");
  });
});

describe("importing over unsaved work", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the open robot when the user declines", async () => {
    const { model, meshes } = sampleRobot();
    app().setModel(newModel("mine"), { dirty: true });
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const bytes = saveProject({ model, meshes });
    await importFiles([{ name: "other.forge", path: "", bytes }]);
    expect(confirm).toHaveBeenCalledOnce();
    expect(app().model.robot).toBe("mine");
  });

  it("opens the project when the user agrees", async () => {
    const { model, meshes } = sampleRobot();
    app().setModel(newModel("mine"), { dirty: true });
    vi.stubGlobal("confirm", () => true);
    await importFiles([{ name: "other.forge", path: "", bytes: saveProject({ model, meshes }) }]);
    expect(app().model.robot).toBe("test_bot");
  });
});
