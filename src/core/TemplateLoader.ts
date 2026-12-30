import { IResource, ITemplateItems } from 'models';
import { IAsset } from 'rewild-routing/lib/IAsset';
import {
  Mesh,
  PointLight,
  Renderer,
  SkinnedInstance,
  Transform,
  instantiateGltfModel,
} from 'rewild-renderer';
import { Asset3D } from './routing/Asset3D';
import { behaviourManager } from './routing/BehaviourManager';
import { PlayerStart } from './routing/PlayerStart';
import { GameManager } from './GameManager';
import { RigidBodyBehaviour } from './routing/behaviours/RigidBodyBehaviour';
import { Animator } from './routing/behaviours/Animator';
import { Creature } from './routing/Creature';
import { SkinnedAsset } from './routing/SkinnedAsset';
import { CreatureBehaviour } from './routing/behaviours/CreatureBehaviour';
import { getCreaturePreset } from './creatures/CreaturePresets';
import { getSchoolFishPreset } from './creatures/SchoolFishPresets';
import { SchoolAsset } from './routing/SchoolAsset';
import { SchoolBehaviour } from './routing/behaviours/SchoolBehaviour';
import { LightAsset } from './routing/LightAsset';
import { createColliderDesc } from './physics/ColliderShapes';
import { LevelReader, PortalAsset } from './routing/PortalAsset';
import { TriggerVolumeAsset } from './routing/TriggerVolumeAsset';
import { TriggerVolume } from './routing/behaviours/TriggerVolume';

export class TemplateLoader {
  templateLibrary: ITemplateItems;
  /** Reads other levels' files, for what a portal shows. */
  levelReader: LevelReader | null = null;

  async load() {
    this.templateLibrary = (await fetch(
      '/templates/template-library.json'
    ).then((res) => res.json())) as ITemplateItems;
  }

  async createResource(
    resource: IResource,
    renderer: Renderer,
    gameManager?: GameManager
  ) {
    const template = resource.templateId
      ? this.templateLibrary.assets.find(
          (asset) => asset.name === resource.templateId
        )
      : null;

    let toReturn: IAsset<IResource>;

    if (resource?.type === 'player-start') {
      toReturn = new PlayerStart();
    } else if (resource?.type === 'portal') {
      toReturn = new PortalAsset(renderer, this.levelReader, gameManager);
    } else if (resource?.type === 'trigger-volume') {
      const volume = new TriggerVolumeAsset();
      if (gameManager) volume.addBehavior(new TriggerVolume());
      else volume.addVisualHelper(renderer);
      toReturn = volume;
    } else if (template?.type === 'light') {
      toReturn = new LightAsset(new PointLight());
      if (toReturn instanceof LightAsset) {
        toReturn.initializeValues(resource || template.resource);

        // If no game manager then its in the editor
        if (!gameManager) toReturn.addVisualHelper(renderer);
      }
    } else if (template?.type === 'asset' && template.school) {
      const school = new SchoolAsset(
        renderer,
        template.school,
        getSchoolFishPreset(template.school),
        !gameManager
      );
      if (gameManager) school.addBehavior(new SchoolBehaviour(school));
      toReturn = school;
    } else if (template?.type === 'asset') {
      const { geometryId, materialId } = template.resource;

      const isModel =
        !!geometryId && renderer.geometryManager.models.has(geometryId);

      // A model carries its own materials, so `materialId` is optional for one
      // and an override when given. Anything else is a bare geometry with
      // nothing to shade it.
      if (!geometryId || (!materialId && !isModel))
        throw new Error(
          `Template ${template.name} is missing geometry or material ID.`
        );

      const override = materialId
        ? renderer.materialManager.get(materialId)
        : null;

      const model = isModel
        ? renderer.geometryManager.getModel(geometryId)
        : null;

      // A skinned model draws through its own instanced passes with its glTF
      // materials. Another imported model brings its own hierarchy; a
      // built-in geometry is a single mesh.
      let skinned: SkinnedInstance | null = null;
      let transform: Transform;
      if (model?.skeleton) {
        skinned = new SkinnedInstance(renderer, geometryId);
        transform = skinned.transform;
      } else if (model) {
        transform = instantiateGltfModel(
          model,
          (primitive) =>
            override ?? renderer.materialManager.get(primitive.materialKey)
        );
      } else {
        transform = new Mesh(
          renderer.geometryManager.get(geometryId),
          override!
        ).transform;
      }

      if (template.preset && !skinned)
        throw new Error(
          `Template ${template.name} names a creature preset but is not skinned.`
        );

      if (skinned) {
        const asset = template.preset
          ? new Creature(
              skinned,
              template,
              getCreaturePreset(template.preset)
            )
          : new SkinnedAsset(skinned, template);
        // Behaviours do not run in the editor, so there it plays idle in place.
        if (gameManager)
          asset.addBehavior(
            asset instanceof Creature
              ? new CreatureBehaviour(asset, gameManager.renderer.sceneBVH)
              : new Animator(asset.animator)
          );
        toReturn = asset;
      } else toReturn = new Asset3D(transform);

      if (gameManager && template.resource.physics) {
        const R = gameManager.RAPIER;
        const phys = template.resource.physics;

        // Determine body type
        let rbDesc: import('@dimforge/rapier3d-compat').RigidBodyDesc;
        switch (phys.bodyType) {
          case 'fixed':
            rbDesc = R.RigidBodyDesc.fixed();
            break;
          case 'kinematic':
            rbDesc = R.RigidBodyDesc.kinematicPositionBased();
            break;
          case 'dynamic':
          default:
            rbDesc = R.RigidBodyDesc.dynamic();
            break;
        }

        // Create the rigid body
        const rb = gameManager.physicsWorld.createRigidBody(rbDesc);
        (toReturn as Asset3D).addBehavior(
          new RigidBodyBehaviour(
            rb,
            gameManager.physicsWorld,
            gameManager.renderer.sceneBVH
          )
        );

        rb.setEnabled(false); // Start disabled until mounted

        if (phys.shape) {
          const collider = gameManager.physicsWorld.createCollider(
            createColliderDesc(R, phys.shape),
            rb
          );

          if (typeof phys.mass === 'number') collider.setMass(phys.mass);
          if (typeof phys.friction === 'number')
            collider.setFriction(phys.friction);
          if (typeof phys.restitution === 'number')
            collider.setRestitution(phys.restitution);
        }
      }

      if (template.behaviors)
        for (const behavior of behaviourManager.createAll(template.behaviors))
          (toReturn as Asset3D).addBehavior(behavior);
    } else
      throw new Error(`Could not find template for actor ${resource.name}`);

    toReturn.name = resource.name;
    toReturn.id = resource.id;
    toReturn.data = resource;
    if (toReturn instanceof Asset3D) toReturn.transform.name = resource.name;
    if (toReturn instanceof PortalAsset) toReturn.applyProperties();
    if (toReturn instanceof TriggerVolumeAsset) toReturn.applyProperties();
    if (toReturn instanceof SchoolAsset) toReturn.applyProperties();

    return toReturn;
  }
}
